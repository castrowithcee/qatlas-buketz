import { betterAuth } from "better-auth";
import {
  APIError,
  createAuthMiddleware,
  getSessionFromCtx,
} from "better-auth/api";
import { twoFactor } from "better-auth/plugins";
import type { Pool } from "pg";
import { getPool } from "@/lib/db";
import { errorFields, log, type LogLevel } from "@/lib/log";
import { sendMail, type Mail } from "@/lib/mail";
import {
  PASSWORD_MAX_LENGTH,
  PASSWORD_MIN_LENGTH,
  readAuthEnv,
} from "./config";
import { isInstanceAdmin } from "./instance-admin";

/** Sliding: every day of use extends it, two weeks without use end it. */
export const SESSION_EXPIRES_IN = 60 * 60 * 24 * 14;
export const SESSION_UPDATE_AGE = 60 * 60 * 24;
export const RESET_TOKEN_EXPIRES_IN = 60 * 60;

export type PasswordMailText = (url: string) => Omit<Mail, "to">;

export const resetMailText: PasswordMailText = (url) => ({
  subject: "Buketz: neues Passwort festlegen",
  text:
    "Über diesen Link legst du ein neues Passwort für dein Buketz-Konto fest:\n\n" +
    `${url}\n\n` +
    "Der Link gilt eine Stunde und nur einmal. Hast du das nicht angefordert, ignoriere diese Mail.",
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

export function createAuth(deps: Partial<AuthDeps> = {}) {
  const { publicUrl, secret } = readAuthEnv();
  const deliver = deps.sendMail ?? sendMail;
  const mailText = deps.passwordMailText ?? resetMailText;
  const deliverInBackground = deps.deliverInBackground ?? true;

  return betterAuth({
    appName: "Buketz",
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
    disabledPaths: ["/sign-up/email"],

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
        await deliver({ to: user.email, ...mailText(url) });
      },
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

    // In the database so that several app processes share the counters.
    rateLimit: {
      enabled: true,
      storage: "database",
      modelName: "auth_rate_limit",
      fields: { lastRequest: "last_request" },
      window: 60,
      max: 100,
      customRules: {
        "/sign-in/email": { window: 300, max: 10 },
        "/request-password-reset": { window: 900, max: 5 },
        "/reset-password": { window: 900, max: 10 },
      },
    },

    advanced: {
      cookiePrefix: "buketz",
      useSecureCookies: publicUrl.protocol === "https:",
      defaultCookieAttributes: { httpOnly: true, sameSite: "lax" },
      database: { generateId: "uuid" },
      backgroundTasks: deliverInBackground
        ? { handler: (task) => void task }
        : undefined,
    },

    hooks: {
      before: createAuthMiddleware(async (ctx) => {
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
      }),
    },

    plugins: [
      twoFactor({
        issuer: "Buketz",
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
    ],
  });
}

export type Auth = ReturnType<typeof createAuth>;

// Created on first use so that building the app needs neither database nor secrets.
let instance: Auth | undefined;

export function getAuth(): Auth {
  instance ??= createAuth();
  return instance;
}
