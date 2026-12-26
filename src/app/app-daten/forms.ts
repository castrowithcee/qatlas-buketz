import { z } from "zod";
import { notPublic } from "@/app/s/answers";
import {
  EXCHANGE_MAX_BYTES,
  exchangeAnswer,
  exchangeTokenSchema,
  isWithoutTurnstile,
} from "@/app/turnstile-exchange";
import { appChoiceQuerySchema } from "@/lib/api/endpoints/app-forms";
import { ApiError } from "@/lib/api/errors";
import { requestedKey } from "@/lib/api/idempotency";
import { parseQuery } from "@/lib/api/query";
import {
  changeOwnEntry,
  exchangeFormToken,
  issueFormChallenge,
  listPublicFormChoices,
  readOwnEntry,
  sendPublicForm,
  type AppFormPlace,
  type ChangeOwnEntryResult,
  type ReadOwnEntryResult,
  type SendPublicFormResult,
} from "@/lib/apps";
import { PUBLIC_FORM_MAX_BYTES } from "@/lib/apps/public-limits";
import { MAX_BOT_PROOF } from "@/lib/bot-protection/challenge";
import { errorFields, log } from "@/lib/log";
import { readBody } from "@/lib/request-body";

/**
 * What the forms of a public app ask for and send, for everybody. The proxy has checked where a form that is sent
 * comes from. No answer tells more than whoever fills the form in can do about it.
 */

const refused = (
  status: number,
  error: string,
  more: object = {},
  headers: Record<string, string> = {},
) => Response.json({ error, ...more }, { status, headers });

function answer(
  result: Exclude<
    SendPublicFormResult | ChangeOwnEntryResult | ReadOwnEntryResult,
    { status: "sent" | "ok" }
  >,
): Response {
  switch (result.status) {
    case "not_found":
      return notPublic();
    case "closed":
    case "full":
    case "expired":
      return refused(409, result.status);
    case "conflict":
      return refused(409, "conflict", { entry: result.entry });
    case "invalid_value":
      return refused(400, "invalid_value", { fieldId: result.fieldId });
    case "wait":
      return refused(
        429,
        "rate_limited",
        { retryAfter: result.seconds },
        { "Retry-After": String(result.seconds) },
      );
  }
}

/** Below a public app the paths of a form in a block. */
const PARTS =
  /^pages\/([^/]+)\/blocks\/([^/]+)\/(challenge|submissions|own-entry(?:\/(?:challenge|changes))?|fields\/([^/]+)\/choices)$/;
function placeOf(appId: string, path: string) {
  const [, pageId, blockId, part, fieldId] = PARTS.exec(path) ?? [];
  if (!pageId || !blockId) return null;
  const place: AppFormPlace = { appId, pageId, blockId };
  return { place, part, fieldId };
}

/** What a challenge at this part is for, null for all others. */
const CHALLENGE_OF = {
  challenge: "app-form",
  "own-entry/challenge": "app-own-entry",
} as const;
const challengeKind = (part = "") =>
  part in CHALLENGE_OF ? CHALLENGE_OF[part as keyof typeof CHALLENGE_OF] : null;

/** What a form asks for at this path, null for every other path. */
export async function readFormPart(
  request: Request,
  appId: string,
  path: string,
): Promise<Response | null> {
  const asked = placeOf(appId, path);
  const kind = challengeKind(asked?.part);
  if (asked && kind) {
    const result = await issueFormChallenge(asked.place, kind, {
      withoutTurnstile: isWithoutTurnstile(new URL(request.url).searchParams),
    });
    return result.status === "ok"
      ? Response.json(result.challenge)
      : answer(result);
  }
  if (!asked?.fieldId) return null;
  const query = parseQuery(appChoiceQuerySchema, new URL(request.url));
  const found = await listPublicFormChoices(asked.place, asked.fieldId, query);
  return found
    ? Response.json({ data: found.choices, more: found.more })
    : notPublic();
}

const sendingSchema = z.strictObject({
  values: z.record(z.string().max(100), z.unknown()),
  proof: z.string().max(MAX_BOT_PROOF),
  trap: z.string(),
});
const tokenSchema = z.strictObject({ token: exchangeTokenSchema });
const secretSchema = z.strictObject({ secret: z.string().max(100) });
const changeSchema = z.strictObject({
  ...sendingSchema.shape,
  ...secretSchema.shape,
  state: z.string(),
});
function parse<T>(schema: z.ZodType<T>, body: string): T | null {
  try {
    return schema.safeParse(JSON.parse(body)).data ?? null;
  } catch {
    return null;
  }
}

const TAKES = new Set([
  ...["submissions", "own-entry", "own-entry/changes"],
  ...Object.keys(CHALLENGE_OF),
]);
/** Without what only a form that is sent has to say. */
const SAYS_NO_KEY = new Set(["own-entry", ...Object.keys(CHALLENGE_OF)]);
/**
 * Sends the form at this path, or opens and changes what was sent with it before. Before either it gives the proof for a
 * token of Turnstile.
 */
export async function sendFormPart(
  request: Request,
  appId: string,
  path: string,
): Promise<Response> {
  const { place, part } = placeOf(appId, path) ?? {};
  if (!place || !TAKES.has(part!)) return notPublic();
  const { headers } = request;
  try {
    // Before the body, which nobody needs without it.
    const key = SAYS_NO_KEY.has(part!) ? "" : requestedKey(request);
    const kind = challengeKind(part);
    const bytes = await readBody(
      request,
      kind ? EXCHANGE_MAX_BYTES : PUBLIC_FORM_MAX_BYTES,
    );
    if (!bytes) return refused(413, "too_large");
    const body = bytes.toString();
    const sent = { headers, key, body };
    if (kind) {
      const input = parse(tokenSchema, body);
      if (!input) return refused(400, "invalid_request");
      const result = await exchangeFormToken(place, kind, input.token, headers);
      switch (result.status) {
        case "not_found":
        case "closed":
        case "full":
          return answer(result);
        default:
          return exchangeAnswer(result);
      }
    }
    if (part === "own-entry") {
      const input = parse(secretSchema, body);
      if (!input) return refused(400, "invalid_request");
      const result = await readOwnEntry(place, input.secret, headers);
      return result.status === "ok"
        ? Response.json(result.entry)
        : answer(result);
    }
    if (part === "submissions") {
      const input = parse(sendingSchema, body);
      if (!input) return refused(400, "invalid_request");
      const result = await sendPublicForm(place, input, sent);
      if (result.status !== "sent") return answer(result);
      return result.editLink
        ? Response.json({ editLink: result.editLink })
        : new Response(null, { status: 204 });
    }
    const input = parse(changeSchema, body);
    if (!input) return refused(400, "invalid_request");
    const result = await changeOwnEntry(place, input, sent);
    return result.status === "sent"
      ? new Response(null, { status: 204 })
      : answer(result);
  } catch (error) {
    if (error instanceof ApiError) return refused(400, "invalid_request");
    // Caught here so that nothing of what was filled in ends up in the error log of the framework. The browser sends
    // the same request once more.
    log("error", "public form not taken", errorFields(error));
    return refused(503, "later", {}, { "Retry-After": "5" });
  }
}
