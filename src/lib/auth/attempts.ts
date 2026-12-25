import { AsyncLocalStorage } from "node:async_hooks";
import { createHash } from "node:crypto";
import {
  APIError,
  getSessionFromCtx,
  type createAuthMiddleware,
} from "better-auth/api";
import { z } from "zod";
import {
  addressLimit,
  attemptKey,
  HOUR,
  QUARTER_HOUR,
  takeAttempt,
  type Attempt,
  type AttemptLimit,
} from "@/lib/rate-limit/attempts";
import {
  DEVICE_COOKIE,
  DEVICE_COOKIE_MAX_AGE,
  knownDevice,
  rememberDevice,
} from "./known-device";

/**
 * Limits of guessing in the sign-in. Only failed attempts count, and neither the answer nor what
 * happens before it depends on whether an address has an account. The checks run in the hooks of
 * Better Auth, which know the endpoint that really answers, whatever the path looked like.
 */

/** Wrong passwords per account, device or account that confirms with its password; wrong codes. */
export const FAILURES = 10;
/** Enough for an office behind one address. */
export const ADDRESS_FAILURES = 100;
export const RESET_MAILS = 5;
export const ADDRESS_RESETS = 100;

export type HookContext = Parameters<
  Parameters<typeof createAuthMiddleware>[0]
>[0];

/** Only a hash of the address reaches the table. */
const hashOf = (email: string) =>
  createHash("sha256").update(email.trim().toLowerCase()).digest("hex");

const failures = (kind: string, who: string): AttemptLimit => ({
  kind,
  who,
  capacity: FAILURES,
  windowSeconds: QUARTER_HOUR,
});
const signInLimit = (email: string) =>
  failures("sign-in-account", hashOf(email));
const resetLimit = (email: string): AttemptLimit => ({
  kind: "reset-recipient",
  who: hashOf(email),
  capacity: RESET_MAILS,
  windowSeconds: HOUR,
});

/** The keys of all counters that name the address of an account. */
export const addressCounterKeys = (email: string): string[] =>
  [signInLimit(email), resetLimit(email)].map(({ kind, who }) =>
    attemptKey(kind, who),
  );

/** For whoever redeems a link of a mail, to set the password. */
export const linkLimit = (headers: Headers): AttemptLimit =>
  addressLimit("link-address", headers, ADDRESS_FAILURES, QUARTER_HOUR);

type Current = {
  attempt?: Attempt;
  /** Whose password was set with the link of a mail. */
  resetEmail?: string;
  /** The hash of the password the request relies on, null while it relies on none. */
  password: string | null;
};
const current = new AsyncLocalStorage<Current>();

/** Runs a request of Better Auth and gives its attempt back unless the answer refuses it. */
export function settleAttempt(
  handle: () => Promise<Response>,
): Promise<Response> {
  const request: Current = { password: null };
  return current.run(request, async () => {
    let failed = false;
    try {
      const response = await handle();
      failed = response.status === 400 || response.status === 401;
      return response;
    } finally {
      if (!failed) await request.attempt?.giveBack();
    }
  });
}

async function count(limits: AttemptLimit[]): Promise<Attempt> {
  const attempt = await takeAttempt(limits);
  if (attempt.refusedFor > 0) {
    throw new APIError(
      "TOO_MANY_REQUESTS",
      {
        message: "Too many requests. Please try again later.",
        code: "TOO_MANY_ATTEMPTS",
        retryAfter: attempt.refusedFor,
      },
      { "Retry-After": String(attempt.refusedFor) },
    );
  }
  return attempt;
}

/** Counts only until the answer tells that it did not fail. */
async function take(limits: AttemptLimit[]): Promise<void> {
  const attempt = await count(limits);
  const request = current.getStore();
  if (request) request.attempt = attempt;
}

const isText = (value: unknown) => typeof value === "string";
const headersOf = (ctx: HookContext) => ctx.headers ?? new Headers();
const deviceCookie = (ctx: HookContext) =>
  ctx.context.createAuthCookie(DEVICE_COOKIE, {
    maxAge: DEVICE_COOKIE_MAX_AGE,
  });
const readDevice = (ctx: HookContext) =>
  ctx.getSignedCookie(deviceCookie(ctx).name, ctx.context.secret);

/** Before a password or the link of a mail is checked. */
export async function takePasswordAttempt(ctx: HookContext): Promise<void> {
  const body = (ctx.body ?? {}) as Record<string, unknown>;
  if (ctx.path === "/reset-password") return take([linkLimit(headersOf(ctx))]);
  if (ctx.path === "/sign-in/email") {
    if (typeof body.email !== "string") return;
    // Failures of others must not lock out who has signed in from this browser before.
    const device = knownDevice(await readDevice(ctx), body.email);
    return take(
      device
        ? [failures("sign-in-device", device)]
        : [
            signInLimit(body.email),
            addressLimit(
              "sign-in-address",
              headersOf(ctx),
              ADDRESS_FAILURES,
              QUARTER_HOUR,
            ),
          ],
    );
  }
  // Whoever is signed in confirms a change of the account with the password.
  // Either name counts, whichever of them the endpoint reads.
  if (![body.currentPassword, body.password].some(isText)) return;
  const session = await getSessionFromCtx(ctx);
  if (session) await take([failures("password-account", session.user.id)]);
}

/** Before a code of the second factor is checked. */
export const takeCodeAttempt = (accountId: string) =>
  take([failures("second-factor", accountId)]);

/**
 * Counts the wish for a mail to set a new password and returns its address, null for one that the
 * endpoint refuses. Every wish counts, whether or not there is an account.
 */
export async function takeResetRequest(
  ctx: HookContext,
): Promise<string | null> {
  const email = z
    .email()
    .safeParse((ctx.body as { email?: unknown } | undefined)?.email);
  if (!email.success) return null;
  await count([
    resetLimit(email.data),
    addressLimit("reset-address", headersOf(ctx), ADDRESS_RESETS, HOUR),
  ]);
  return email.data;
}

export function notePasswordReset(email: string): void {
  const request = current.getStore();
  if (request) request.resetEmail = email;
}

export function notePassword(hash: string | null): void {
  const request = current.getStore();
  if (request) request.password = hash;
}

/** Undefined without a request. */
export const notedPassword = () => current.getStore()?.password;

/** After a completed sign-in, or a new password set with the link of a mail. */
export async function keepDevice(ctx: HookContext): Promise<void> {
  const resetEmail =
    ctx.path === "/reset-password" ? current.getStore()?.resetEmail : undefined;
  const email = resetEmail ?? signedInEmail(ctx);
  if (!email) return;
  const { name, attributes } = deviceCookie(ctx);
  // A fresh device after a reset, so that failures before it do not lock out the owner of the mailbox.
  const value = rememberDevice(await readDevice(ctx), email, {
    fresh: resetEmail !== undefined,
  });
  await ctx.setSignedCookie(name, value, ctx.context.secret, attributes);
}

function signedInEmail(ctx: HookContext): string | undefined {
  const user = ctx.context.newSession?.user as
    { email: string; twoFactorEnabled?: boolean | null } | undefined;
  if (!user) return undefined;
  // With a second factor, Better Auth takes the session of the password back after this.
  if (ctx.path === "/sign-in/email") {
    return user.twoFactorEnabled ? undefined : user.email;
  }
  return ctx.path.startsWith("/two-factor/verify-") ? user.email : undefined;
}
