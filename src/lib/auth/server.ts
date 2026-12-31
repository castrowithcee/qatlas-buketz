import { randomBytes } from "node:crypto";
import { BASE_ERROR_CODES, betterAuth } from "better-auth";
import {
  APIError,
  createAuthMiddleware,
  getSessionFromCtx,
} from "better-auth/api";
import { symmetricDecrypt, verifyPassword } from "better-auth/crypto";
import { twoFactor } from "better-auth/plugins";
import type { Pool } from "pg";
import { getPool, query } from "@/lib/db";
import { errorFields, log, type LogLevel } from "@/lib/log";
import { sendMail, type Mail } from "@/lib/mail";
import {
  COOKIE_PREFIX,
  PASSWORD_MAX_LENGTH,
  PASSWORD_MIN_LENGTH,
  readAuthEnv,
} from "./config";
import { TIME_ZONE_COOKIE } from "@/lib/accounts/time-zone-rules";
import {
  holdsPassword,
  isAccountOpen,
  readPassword,
  recordSignIn,
} from "./account-state";
import {
  keepDevice,
  notedPassword,
  notePassword,
  notePasswordReset,
  noteTokenChoice,
  revokesTokens,
  settleAttempt,
  takeCodeAttempt,
  takePasswordAttempt,
  takeResetRequest,
  type HookContext,
} from "./attempts";
import { readAppAddress } from "@/lib/apps/address-rules";
import {
  assistantPlugins,
  assistantServer,
  closedEndpoints,
  prepareAssistantRequest,
} from "@/lib/assistants/provider";
import { readAppSignIn } from "@/lib/apps/sign-in";
import { isInstanceAdmin } from "./instance-admin";
import {
  APP_PARAM,
  CONNECT_ASSISTANT_PATH,
  NEW_PASSWORD_PATH,
  passwordPath,
} from "./routes";
import {
  claimTotpStep,
  matchingTotpStep,
  readEncryptedTotpSecret,
} from "./totp-replay";

/** Sliding: every day of use extends it, two weeks without use end it. */
export const SESSION_EXPIRES_IN = 60 * 60 * 24 * 14;
export const SESSION_UPDATE_AGE = 60 * 60 * 24;
export const RESET_TOKEN_EXPIRES_IN = 60 * 60;

export type PasswordMailText = (url: string) => Omit<Mail, "to">;

export const resetMailText: PasswordMailText = (url) => ({
  subject: "Qatlas One: neues Passwort festlegen",
  text:
    "Über diesen Link legst du ein neues Passwort für dein Qatlas-One-Konto fest:\n\n" +
    `${url}\n\n` +
    "Der Link gilt eine Stunde und nur einmal. Hast du das nicht angefordert, ignoriere diese Mail.",
});

const adminResetMailText: PasswordMailText = (url) => ({
  subject: "Qatlas One: Dein Passwort wurde zurückgesetzt",
  text:
    "Ein Instanz-Admin hat das Passwort deines Qatlas-One-Kontos zurückgesetzt. Das bisherige gilt nicht mehr, und alle Sitzungen sind beendet. Über diesen Link legst du ein neues fest:\n\n" +
    `${url}\n\n` +
    "Der Link gilt eine Stunde und nur einmal. Danach forderst du auf der Anmeldeseite über „Passwort vergessen“ einen neuen an.",
});

export type AuthDeps = {
  database: Pool;
  /** Server: true, so that response time does not reveal whether an address has an account. */
  deliverInBackground: boolean;
  sendMail: (mail: Mail) => Promise<void>;
  passwordMailText: PasswordMailText;
};

function authLogger(level: LogLevel, message: string, ...args: unknown[]) {
  if (level === "debug" || level === "info") return;
  // Arguments may hold request data; only error names and codes are kept.
  const error = args.find((arg) => arg instanceof Error);
  log(level, `auth: ${message}`, error ? errorFields(error) : undefined);
}

/** The account whose code is being verified: the session (set-up) or the sign-in challenge. */
async function codeAccount(ctx: HookContext): Promise<string | undefined> {
  const session = await getSessionFromCtx(ctx);
  if (session) return session.user.id;
  const cookie = ctx.context.createAuthCookie("two_factor");
  const challenge = await ctx.getSignedCookie(cookie.name, ctx.context.secret);
  if (!challenge) return undefined;
  const pending = await ctx.context.internalAdapter.findVerificationValue(
    challenge as string,
  );
  return pending?.value;
}

/**
 * Lets a code through to Better Auth only if it is the first one accepted for its time step or a
 * later one. A code that is not valid at all passes untouched, so that Better Auth refuses it.
 */
async function claimTotpCode(ctx: HookContext, userId: string): Promise<void> {
  const code = (ctx.body as { code?: unknown } | undefined)?.code;
  if (typeof code !== "string") return;
  const stored = await readEncryptedTotpSecret(userId);
  if (!stored) return;
  const secret = await symmetricDecrypt({
    key: ctx.context.secretConfig,
    data: stored,
  });
  // Imported secrets ("base32:") are never created by this app.
  const step = secret.startsWith("base32:")
    ? null
    : matchingTotpStep(secret, code);
  if (step === null) return;
  if (!(await claimTotpStep(userId, step))) {
    throw new APIError("UNAUTHORIZED", {
      message: "Invalid code",
      code: "INVALID_CODE",
    });
  }
}

/**
 * Whether the account still has the password this request started with. Asked after something was created,
 * so that a new password either finds and ends that or is seen here.
 */
async function isUpToDate(accountId: string): Promise<boolean> {
  const noted = notedPassword();
  // Without a request it is the app itself.
  return noted === undefined || (await holdsPassword(accountId, noted));
}

/**
 * The app whose sign-in somebody comes from who asks for a new password, read from nothing but its address. Only one that
 * shows itself there: a mail of Qatlas One carries no word that somebody else made up.
 */
async function appToReturnTo(ctx: HookContext): Promise<string | null> {
  const { redirectTo } = (ctx.body ?? {}) as { redirectTo?: unknown };
  if (typeof redirectTo !== "string" || !URL.canParse(redirectTo)) return null;
  const address = readAppAddress(
    new URL(redirectTo).searchParams.get(APP_PARAM),
  );
  return address && (await readAppSignIn(address)) ? address : null;
}

const refuseSignIn = () =>
  APIError.from("UNAUTHORIZED", BASE_ERROR_CODES.INVALID_EMAIL_OR_PASSWORD);

export function createAuth(deps: Partial<AuthDeps> = {}) {
  const { publicUrl, secret } = readAuthEnv();
  const deliver = deps.sendMail ?? sendMail;
  const mailText = deps.passwordMailText ?? resetMailText;
  const deliverInBackground = deps.deliverInBackground ?? true;
  const assistants = assistantServer(publicUrl);
  const plugins = assistants ? assistantPlugins(assistants) : [];
  const closed = closedEndpoints(plugins);
  const requestReset = (email: string, app: string | null): Promise<unknown> =>
    auth.api.requestPasswordReset({
      body: {
        email,
        redirectTo: new URL(passwordPath(NEW_PASSWORD_PATH, app), publicUrl)
          .href,
      },
    });

  const auth = betterAuth({
    appName: "Qatlas One",
    baseURL: publicUrl.origin,
    secret,
    // Writes with a cookie must come from this origin (CSRF); redirect targets are limited to it.
    trustedOrigins: [publicUrl.origin],
    database: deps.database ?? getPool(),
    telemetry: { enabled: false },
    // Not "warn": that level makes Better Auth print every API error a second time through
    // its own plain-text logger, bypassing this one. authLogger drops info itself.
    logger: { level: "info", log: authLogger },
    // Accounts come from the bootstrap command or an invitation only.
    disabledPaths: ["/sign-up/email", ...closed],
    // For a request of an assistant that names no address to go back to. Nothing else leads there.
    onAPIError: { errorURL: publicUrl.origin + CONNECT_ASSISTANT_PATH },

    emailAndPassword: {
      enabled: true,
      disableSignUp: true,
      autoSignIn: false,
      // Length over composition rules (NIST SP 800-63B).
      minPasswordLength: PASSWORD_MIN_LENGTH,
      maxPasswordLength: PASSWORD_MAX_LENGTH,
      resetPasswordTokenExpiresIn: RESET_TOKEN_EXPIRES_IN,
      revokeSessionsOnPasswordReset: true,
      sendResetPassword: async ({ user, url }) => {
        if (!(await isAccountOpen(user.id))) return;
        await deliver({ to: user.email, ...mailText(url) });
      },
      password: {
        verify: async (data) => {
          const isRight = await verifyPassword(data);
          if (isRight) notePassword(data.hash);
          return isRight;
        },
      },
      onPasswordReset: async ({ user }) => notePasswordReset(user.email),
    },

    session: {
      modelName: "auth_session",
      fields: {
        expiresAt: "expires_at",
        createdAt: "created_at",
        updatedAt: "updated_at",
        ipAddress: "ip_address",
        userAgent: "user_agent",
        userId: "user_id",
      },
      expiresIn: SESSION_EXPIRES_IN,
      updateAge: SESSION_UPDATE_AGE,
      // A cookie cache would keep a revoked session usable until the cache expires.
      cookieCache: { enabled: false },
    },

    databaseHooks: {
      session: {
        create: {
          // Every way in ends here. The same answer as for a wrong password, after the same work.
          before: async (session) => {
            if (!(await isAccountOpen(session.userId))) {
              throw refuseSignIn();
            }
          },
          // With a second factor the password opens a session as well, which Better Auth takes back.
          after: async (session, ctx) => {
            // A change of the password opens its session with the new one.
            if (
              ctx?.path !== "/change-password" &&
              !(await isUpToDate(session.userId))
            ) {
              await query("DELETE FROM auth_session WHERE id = $1", [
                session.id,
              ]);
              throw refuseSignIn();
            }
            await recordSignIn(
              session.userId,
              ctx?.path === "/sign-in/email",
              ctx?.getCookie(TIME_ZONE_COOKIE),
            );
          },
        },
      },
      verification: {
        create: {
          // The first of the two rows of a sign-in that waits for its second factor names the account.
          after: async ({ id, value }, ctx) => {
            if (ctx?.path !== "/sign-in/email" || value === "0") return;
            if (await isUpToDate(value)) return;
            await query("DELETE FROM auth_verification WHERE id = $1", [id]);
            throw refuseSignIn();
          },
        },
      },
      account: {
        update: {
          // The database ends everything but this session, and refuses if the password is another by now.
          before: async (_, ctx) => {
            const data = { revokeTokens: revokesTokens() };
            if (ctx?.path !== "/change-password") return { data };
            const session = await getSessionFromCtx(ctx);
            return {
              data: {
                ...data,
                changedIn: session?.session.id,
                formerPassword: notedPassword(),
              },
            };
          },
        },
      },
    },

    user: {
      modelName: "auth_user",
      fields: {
        emailVerified: "email_verified",
        createdAt: "created_at",
        updatedAt: "updated_at",
      },
    },

    account: {
      modelName: "auth_account",
      fields: {
        accountId: "account_id",
        providerId: "provider_id",
        userId: "user_id",
        accessToken: "access_token",
        refreshToken: "refresh_token",
        idToken: "id_token",
        accessTokenExpiresAt: "access_token_expires_at",
        refreshTokenExpiresAt: "refresh_token_expires_at",
        createdAt: "created_at",
        updatedAt: "updated_at",
      },
      additionalFields: {
        changedIn: {
          type: "string",
          required: false,
          input: false,
          returned: false,
          fieldName: "changed_in",
        },
        formerPassword: {
          type: "string",
          required: false,
          input: false,
          returned: false,
          fieldName: "former_password",
        },
        revokeTokens: {
          type: "boolean",
          required: false,
          input: false,
          returned: false,
          fieldName: "revoke_tokens",
        },
      },
    },

    verification: {
      modelName: "auth_verification",
      fields: {
        expiresAt: "expires_at",
        createdAt: "created_at",
        updatedAt: "updated_at",
      },
      // Reset tokens and 2FA challenges are stored as hashes, not usable from a database dump.
      storeIdentifier: "hashed",
    },

    // Its limits per address and path would lock out an office. What counts instead: requests in the
    // route handler, attempts in the hooks below.
    rateLimit: { enabled: false },

    advanced: {
      cookiePrefix: COOKIE_PREFIX,
      useSecureCookies: publicUrl.protocol === "https:",
      defaultCookieAttributes: { httpOnly: true, sameSite: "lax" },
      database: {
        generateId: "uuid",
        // One query for an account with its password, so that an unknown address takes no fewer.
        joins: true,
      },
      backgroundTasks: deliverInBackground
        ? { handler: (task) => void task }
        : undefined,
    },

    hooks: {
      before: createAuthMiddleware(async (ctx) => {
        // What only the app itself calls has no path.
        if (typeof ctx.path !== "string") return;
        if (assistants) {
          const prepared = await prepareAssistantRequest(
            ctx,
            assistants,
            closed,
          );
          if (prepared) return prepared;
        }
        // A trusted device would skip the second factor on later sign-ins.
        if (
          ctx.path.startsWith("/two-factor/verify-") &&
          (ctx.body as { trustDevice?: unknown } | undefined)?.trustDevice
        ) {
          throw new APIError("BAD_REQUEST", {
            message: "Trusted devices are not supported",
          });
        }
        if (ctx.path === "/two-factor/disable") {
          const session = await getSessionFromCtx(ctx);
          if (session && (await isInstanceAdmin(session.user.id))) {
            throw new APIError("FORBIDDEN", {
              message: "The second factor is mandatory for instance admins",
            });
          }
        }
        // Without a request it is the app itself, for an instance admin or the bootstrap command.
        if (ctx.path === "/request-password-reset" && ctx.request) {
          const email = await takeResetRequest(ctx);
          if (!email) return;
          // Whether there is an account is looked up apart from the answer, so its time tells nothing.
          appToReturnTo(ctx)
            .then((app) => requestReset(email, app))
            .catch((error: unknown) =>
              log("error", "password reset failed", errorFields(error)),
            );
          return ctx.json({
            status: true,
            message:
              "If this email exists in our system, check your email for the reset link",
          });
        }
        if (["/change-password", "/reset-password"].includes(ctx.path)) {
          noteTokenChoice(ctx);
        }
        if (!ctx.path.startsWith("/two-factor/verify-")) {
          return takePasswordAttempt(ctx);
        }
        const accountId = await codeAccount(ctx);
        if (!accountId) return;
        const session = await getSessionFromCtx(ctx);
        notePassword(await readPassword(accountId, session?.session.id));
        await takeCodeAttempt(accountId);
        // Last, so that a request rejected above does not use up its code.
        if (ctx.path === "/two-factor/verify-totp") {
          await claimTotpCode(ctx, accountId);
        }
      }),
      after: createAuthMiddleware(keepDevice),
    },

    plugins: [
      twoFactor({
        issuer: "Qatlas One",
        // Counted in the hook above, where attempts at the same time and used codes count too.
        accountLockout: { enabled: false },
        schema: {
          user: { fields: { twoFactorEnabled: "two_factor_enabled" } },
          twoFactor: {
            modelName: "auth_two_factor",
            fields: {
              backupCodes: "backup_codes",
              userId: "user_id",
              failedVerificationCount: "failed_verification_count",
              lockedUntil: "locked_until",
            },
          },
        },
      }),
      // Not in the type: whether they are there depends on the address of the instance. See src/lib/assistants/api.ts.
      ...(plugins as never[]),
    ],
  });
  return {
    ...auth,
    assistants,
    handler: (request: Request) => settleAttempt(() => auth.handler(request)),
  };
}

export type Auth = ReturnType<typeof createAuth>;

// Created on first use so that building the app needs neither database nor secrets.
let instance: Auth | undefined;

export function getAuth(): Auth {
  instance ??= createAuth();
  return instance;
}

/** The hash of a password nobody knows. */
export async function unusablePasswordHash(): Promise<string> {
  const { password } = await getAuth().$context;
  return password.hash(randomBytes(32).toString("base64url"));
}

/**
 * Mails a link to set a new password after an instance admin reset the old one. Tells whether the
 * mail went out.
 */
export async function sendPasswordResetByAdmin(
  email: string,
): Promise<boolean> {
  let sent = false;
  const auth = createAuth({
    deliverInBackground: false,
    passwordMailText: adminResetMailText,
    sendMail: async (mail) => {
      await sendMail(mail);
      sent = true;
    },
  });
  await auth.api.requestPasswordReset({
    body: {
      email,
      redirectTo: new URL(NEW_PASSWORD_PATH, readAuthEnv().publicUrl).href,
    },
  });
  return sent;
}
