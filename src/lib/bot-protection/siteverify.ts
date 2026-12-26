import { z } from "zod";
import { errorFields, log } from "@/lib/log";

const SITEVERIFY = "https://challenges.cloudflare.com/turnstile/v0/siteverify";
const ANSWER_MS = 5_000;

const answerSchema = z.object({
  success: z.boolean(),
  "error-codes": z.array(z.string()).default([]),
  hostname: z.string().optional(),
  action: z.string().optional(),
  metadata: z.object({ result_with_testing_key: z.boolean() }).partial(),
});
export type Siteverify =
  | {
      status: "answered";
      success: boolean;
      codes: string[];
      hostname: string | null;
      action: string | null;
      /** Of a key that Cloudflare gives everybody for tests. It names neither the host nor the action. */
      isTest: boolean;
    }
  | { status: "wrong_secret" }
  /** No answer, or none about the token. */
  | { status: "unavailable" };

/**
 * What Cloudflare says of a token. The one place that the secret of a widget goes to. Where the visitor is stays here:
 * Cloudflare does not need it.
 */
export async function siteverify(
  secret: string,
  token: string,
): Promise<Siteverify> {
  let answer: z.infer<typeof answerSchema>;
  try {
    // The stand-in of the tests, see compose.ci.yaml.
    const address = process.env.TURNSTILE_TEST_SITEVERIFY || SITEVERIFY;
    const response = await fetch(address, {
      method: "POST",
      body: new URLSearchParams({ secret, response: token }),
      cache: "no-store",
      redirect: "error",
      signal: AbortSignal.timeout(ANSWER_MS),
    });
    if (response.status >= 500) {
      log("warn", "turnstile not available", { status: response.status });
      return { status: "unavailable" };
    }
    // A wrong secret is told with status 400.
    const body = (await response.json()) as object;
    answer = answerSchema.parse({ metadata: {}, ...body });
  } catch (error) {
    log("warn", "turnstile not available", errorFields(error));
    return { status: "unavailable" };
  }
  const codes = answer["error-codes"];
  if (codes.some((code) => /^(invalid|missing)-input-secret$/.test(code))) {
    log("warn", "turnstile refuses the keys", { codes });
    return { status: "wrong_secret" };
  }
  if (codes.includes("internal-error")) {
    log("warn", "turnstile not available", { codes });
    return { status: "unavailable" };
  }
  return {
    status: "answered",
    success: answer.success,
    codes,
    hostname: answer.hostname ?? null,
    action: answer.action ?? null,
    isTest: answer.metadata.result_with_testing_key === true,
  };
}
