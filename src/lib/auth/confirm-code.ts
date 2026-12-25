import { readAuthEnv } from "./config";
import { getAuth, type Auth } from "./server";

export type CodeConfirmation =
  | { status: "confirmed" }
  | { status: "wrong_code" }
  /** Too many wrong codes, here and in the sign-in together. retryAfter in seconds. */
  | { status: "too_many_attempts"; retryAfter: number };

/**
 * Checks a code of the authenticator app of whoever is signed in, for an operation that a session
 * alone must not do. The check is that of the sign-in, with its limit and its memory of used codes.
 * The caller has checked the session and that the second factor is confirmed: with one that is not,
 * a right code would turn it on.
 */
export async function confirmTotpCode(
  headers: Headers,
  code: string,
  auth: Pick<Auth, "handler"> = getAuth(),
): Promise<CodeConfirmation> {
  const { publicUrl } = readAuthEnv();
  const response = await auth.handler(
    new Request(new URL("/api/auth/two-factor/verify-totp", publicUrl), {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Origin: publicUrl.origin,
        Cookie: headers.get("cookie") ?? "",
      },
      body: JSON.stringify({ code }),
    }),
  );
  if (response.ok) return { status: "confirmed" };
  if (response.status === 429) {
    const retryAfter = Number(response.headers.get("Retry-After"));
    return { status: "too_many_attempts", retryAfter };
  }
  if (response.status === 401) return { status: "wrong_code" };
  throw new Error(`The code was not checked: ${response.status}`);
}
