/** Environment values and limits of the sign-in layer. Imported by client code too. */

/** Of the names of all cookies of the sign-in. */
export const COOKIE_PREFIX = "buketz";
export const PASSWORD_MIN_LENGTH = 12;
export const PASSWORD_MAX_LENGTH = 128;
/** The code of an answer: the password is changed, but other sessions are still open. */
export const SESSIONS_NOT_ENDED = "SESSIONS_NOT_ENDED";

export type AuthEnv = {
  /** Public address of the instance, origin only (scheme, host, port). */
  publicUrl: URL;
  secret: string;
};

export function readAuthEnv(
  env: Record<string, string | undefined> = process.env,
): AuthEnv {
  const raw = env.PUBLIC_URL;
  if (!raw) throw new Error("Environment variable PUBLIC_URL is missing");
  let publicUrl: URL;
  try {
    publicUrl = new URL(raw);
  } catch {
    throw new Error("Environment variable PUBLIC_URL is not a valid URL");
  }
  if (publicUrl.protocol !== "https:" && publicUrl.protocol !== "http:") {
    throw new Error("Environment variable PUBLIC_URL must use http or https");
  }
  // Cookies, origin checks and mail links all derive from this one origin.
  if (publicUrl.pathname !== "/" || publicUrl.search || publicUrl.hash) {
    throw new Error("Environment variable PUBLIC_URL must not contain a path");
  }
  return { publicUrl, secret: readAuthSecret(env) };
}

/** The secret alone, for whoever needs no public address. */
export function readAuthSecret(
  env: Record<string, string | undefined> = process.env,
): string {
  const secret = env.BETTER_AUTH_SECRET;
  if (!secret) {
    throw new Error("Environment variable BETTER_AUTH_SECRET is missing");
  }
  if (secret.length < 32) {
    throw new Error(
      "Environment variable BETTER_AUTH_SECRET must have at least 32 characters",
    );
  }
  return secret;
}
