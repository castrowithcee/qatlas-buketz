/** The worker's side of the fetcher service. Its answers are checked like any foreign input. */
import { z } from "zod";
import {
  detectContentType,
  INLINE_CONTENT_TYPES,
  SNIFFED_BYTES,
} from "@/lib/files/rules";
import { pingService } from "@/lib/health/ping";
import {
  CALENDAR_FETCH_REASONS,
  CALENDAR_TYPE,
  FETCHER_PORT,
  ICON_MAX_BYTES,
  IMAGE_MAX_BYTES,
  MAX_CALENDAR_BYTES,
  RELEASE_LIMITS,
  TEXT_LIMITS,
  UNAVAILABLE_REASONS,
  type CalendarFetchReason,
  type UnavailableReason,
  type WireAsset,
} from "./protocol";

const FETCHER_URL = `http://fetcher:${FETCHER_PORT}`;
const TIMEOUT_MS = 15_000;

/** Whether the service answers at all. */
export const pingFetcher = (baseUrl = FETCHER_URL): Promise<boolean> =>
  pingService(baseUrl);

const base64Length = (bytes: number) => Math.ceil(bytes / 3) * 4;
// Two assets plus the texts, escaped generously.
const MAX_ANSWER_BYTES =
  base64Length(IMAGE_MAX_BYTES) + base64Length(ICON_MAX_BYTES) + 64 * 1024;

const text = (maxLength: number) =>
  z
    .string()
    .min(1)
    .max(maxLength)
    .refine((value) => value.isWellFormed() && !/\p{Cc}/u.test(value))
    .nullable();

// Their size is checked after decoding, the whole answer while reading.
const asset = z
  .object({ contentType: z.string(), data: z.base64() })
  .nullable();

const answerSchema = z.discriminatedUnion("status", [
  z.object({
    status: z.literal("ok"),
    title: text(TEXT_LIMITS.title),
    description: text(TEXT_LIMITS.description),
    siteName: text(TEXT_LIMITS.siteName),
    image: asset,
    icon: asset,
  }),
  z.object({
    status: z.literal("unavailable"),
    reason: z.enum(UNAVAILABLE_REASONS),
  }),
]);

export type PreviewAsset = { contentType: string; data: Buffer };

export type PreviewResult =
  | {
      kind: "ok";
      title: string | null;
      description: string | null;
      siteName: string | null;
      image: PreviewAsset | null;
      icon: PreviewAsset | null;
    }
  /** The page: asking again changes nothing. */
  | { kind: "unavailable"; reason: UnavailableReason }
  /** The service is unreachable, busy or broken: worth another attempt. */
  | { kind: "retry" };

/** The asset with the type its content shows, null when that is not an allowed one. */
function checkAsset(
  wire: WireAsset | null,
  maxBytes: number,
): PreviewAsset | null {
  if (!wire) return null;
  const data = Buffer.from(wire.data, "base64");
  const contentType = detectContentType(data.subarray(0, SNIFFED_BYTES));
  return data.length <= maxBytes && INLINE_CONTENT_TYPES.has(contentType)
    ? { contentType, data }
    : null;
}

/** The body, null when it is larger than any honest answer. */
async function readBytes(
  response: Response,
  maxBytes: number,
): Promise<Buffer | null> {
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of response.body ?? []) {
    size += chunk.length;
    if (size > maxBytes) return null;
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}
const readAnswer = async (response: Response): Promise<string | null> =>
  (await readBytes(response, MAX_ANSWER_BYTES))?.toString("utf8") ?? null;

export async function requestPreview(
  url: string,
  { baseUrl = FETCHER_URL, timeoutMs = TIMEOUT_MS } = {},
): Promise<PreviewResult> {
  let answer: z.infer<typeof answerSchema>;
  try {
    const response = await fetch(`${baseUrl}/preview`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ url }),
      redirect: "error",
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (response.status !== 200) {
      await response.body?.cancel();
      return { kind: "retry" };
    }
    const body = await readAnswer(response);
    if (body === null) return { kind: "retry" };
    answer = answerSchema.parse(JSON.parse(body));
  } catch {
    // Errors name addresses, so none of them is passed on.
    return { kind: "retry" };
  }
  if (answer.status === "unavailable") {
    return { kind: "unavailable", reason: answer.reason };
  }
  return {
    kind: "ok",
    title: answer.title,
    description: answer.description,
    siteName: answer.siteName,
    image: checkAsset(answer.image, IMAGE_MAX_BYTES),
    icon: checkAsset(answer.icon, ICON_MAX_BYTES),
  };
}

const releaseSchema = z.object({
  status: z.literal("ok"),
  tag: z.string().max(RELEASE_LIMITS.tag),
  body: z.string().max(RELEASE_LIMITS.body),
});

/** The newest release, null when there is none to be had right now, whatever the reason. */
export async function requestRelease({
  baseUrl = FETCHER_URL,
  timeoutMs = TIMEOUT_MS,
} = {}): Promise<{ tag: string; body: string } | null> {
  try {
    const response = await fetch(`${baseUrl}/release`, {
      redirect: "error",
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (response.status !== 200) {
      await response.body?.cancel();
      return null;
    }
    const body = await readAnswer(response);
    if (body === null) return null;
    const answer = releaseSchema.safeParse(JSON.parse(body));
    return answer.success ? answer.data : null;
  } catch {
    return null;
  }
}

const refusalSchema = z.object({
  status: z.literal("unavailable"),
  reason: z.enum(CALENDAR_FETCH_REASONS),
});

export type CalendarResult =
  | { kind: "ok"; data: Buffer }
  | { kind: "unavailable"; reason: CalendarFetchReason }
  /** The service is of an older version, so asking again changes nothing. */
  | { kind: "unsupported" }
  /** The service is unreachable, busy or broken: worth another attempt. */
  | { kind: "retry" };

/** The calendar as the server behind the address wrote it, up to MAX_CALENDAR_BYTES. */
export async function requestCalendar(
  url: string,
  { baseUrl = FETCHER_URL, timeoutMs = TIMEOUT_MS } = {},
): Promise<CalendarResult> {
  try {
    const response = await fetch(`${baseUrl}/calendar`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ url }),
      redirect: "error",
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (response.status !== 200) {
      await response.body?.cancel();
      return { kind: response.status === 404 ? "unsupported" : "retry" };
    }
    const isCalendar = response.headers.get("content-type") === CALENDAR_TYPE;
    const data = await readBytes(response, MAX_CALENDAR_BYTES);
    if (data === null) return { kind: "retry" };
    if (isCalendar) return { kind: "ok", data };
    const { reason } = refusalSchema.parse(JSON.parse(data.toString("utf8")));
    return { kind: "unavailable", reason };
  } catch {
    // As above: errors name addresses.
    return { kind: "retry" };
  }
}
