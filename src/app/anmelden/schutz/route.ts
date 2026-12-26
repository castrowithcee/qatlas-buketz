import { z } from "zod";
import {
  EXCHANGE_MAX_BYTES,
  exchangeAnswer,
  exchangeTokenSchema,
  isWithoutTurnstile,
} from "@/app/turnstile-exchange";
import { readAppAddress } from "@/lib/apps/address-rules";
import { readAuthEnv } from "@/lib/auth/config";
import { APP_PARAM } from "@/lib/auth/routes";
import {
  exchangeSignInToken,
  issueSignInChallenge,
} from "@/lib/auth/sign-in-protection";
import { withPublicPool } from "@/lib/db";
import { errorFields, log } from "@/lib/log";
import { readBody } from "@/lib/request-body";

/**
 * What protects a sign-in against bots, for everybody: a challenge, and for the token of Turnstile a proof. APP_PARAM
 * names the app whose sign-in it is. No answer tells whether there is such an app.
 */

export const dynamic = "force-dynamic";

async function answered(answer: () => Promise<Response>): Promise<Response> {
  let response: Response;
  try {
    response = await withPublicPool(answer);
  } catch (error) {
    log("error", "sign-in protection failed", errorFields(error));
    response = Response.json({ error: "later" }, { status: 503 });
  }
  response.headers.set("Cache-Control", "no-store");
  return response;
}

const readApp = ({ url }: Request) => {
  const query = new URL(url).searchParams;
  return { query, app: readAppAddress(query.get(APP_PARAM)) };
};

export function GET(request: Request): Promise<Response> {
  const { query, app } = readApp(request);
  return answered(async () =>
    Response.json(
      await issueSignInChallenge(app, {
        withoutTurnstile: isWithoutTurnstile(query),
      }),
    ),
  );
}

const inputSchema = z.strictObject({ token: exchangeTokenSchema });

export async function POST(request: Request): Promise<Response> {
  const { app } = readApp(request);
  return answered(async () => {
    // Not a cookie write, but checked like one: only the own form may ask Cloudflare here.
    if (request.headers.get("origin") !== readAuthEnv().publicUrl.origin) {
      return Response.json({ error: "forbidden" }, { status: 403 });
    }
    const body = await readBody(request, EXCHANGE_MAX_BYTES);
    if (!body) return Response.json({ error: "too_large" }, { status: 413 });
    const input = parse(body.toString());
    if (!input) {
      return Response.json({ error: "invalid_request" }, { status: 400 });
    }
    return exchangeAnswer(
      await exchangeSignInToken(app, input.token, request.headers),
    );
  });
}

function parse(body: string): z.infer<typeof inputSchema> | null {
  try {
    return inputSchema.safeParse(JSON.parse(body)).data ?? null;
  } catch {
    return null;
  }
}
