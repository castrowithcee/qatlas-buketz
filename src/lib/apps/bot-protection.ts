import type { Actor } from "@/lib/auth/actor";
import type { LockRefused } from "@/lib/bases/shared";
import {
  readTurnstileKeys,
  type StoredTurnstileKeys,
  type TurnstileKeys,
} from "@/lib/bot-protection";
import {
  isBotProtection,
  type BotProtection,
} from "@/lib/bot-protection/challenge";
import { query, withActingAccount, withPublicPool } from "@/lib/db";
import { lockManaged, selectManaged, type NotManaged } from "./access";

/**
 * How the forms and the sign-in of an app are protected against bots. Needs project.manage in the base and a person,
 * never a token, like the public state of the app. It counts at once and not with the next version, and a copy of the
 * app starts without it.
 */

export type AppBotProtection = {
  /** workspace: whatever that has chosen. */
  protection: BotProtection | "workspace";
  /** Asks at the sign-in of the app from the first attempt on, otherwise only after failures. */
  alwaysAtSignIn: boolean;
};
const DEFAULT_APP_BOT_PROTECTION: AppBotProtection = {
  protection: "workspace",
  alwaysAtSignIn: false,
};

export type GetAppBotProtectionResult =
  | ({ status: "ok" } & AppBotProtection & {
        /** Without keys it is ALTCHA in any case. Which ones they are stays with those who manage the workspace. */
        workspace: { protection: BotProtection; hasKeys: boolean };
      })
  | NotManaged;

export function getAppBotProtection(
  actor: Actor,
  baseId: string,
  appId: string,
): Promise<GetAppBotProtectionResult> {
  return withActingAccount(actor, async (client) => {
    const app = await selectManaged(client, actor, baseId, appId);
    if (app.status !== "ok") return app;
    const { rows } = await client.query<AppBotProtection>(
      `SELECT COALESCE(protection, 'workspace') AS protection, always_at_sign_in AS "alwaysAtSignIn"
         FROM base_app_bot_protection WHERE app_id = $1`,
      [app.id],
    );
    const around = await client.query<{
      workspace: { protection: BotProtection; hasKeys: boolean };
    }>("SELECT app.bot_protection_around_app($1) AS workspace", [app.id]);
    return {
      status: "ok" as const,
      ...(rows[0] ?? DEFAULT_APP_BOT_PROTECTION),
      ...around.rows[0]!,
    };
  });
}

export type ChangeAppBotProtectionResult =
  { status: "changed" } | { status: "invalid" } | LockRefused;

export async function changeAppBotProtection(
  actor: Actor,
  baseId: string,
  appId: string,
  { protection, alwaysAtSignIn }: AppBotProtection,
): Promise<ChangeAppBotProtectionResult> {
  if (
    !(protection === "workspace" || isBotProtection(protection)) ||
    typeof alwaysAtSignIn !== "boolean"
  ) {
    return { status: "invalid" };
  }
  return withActingAccount<ChangeAppBotProtectionResult>(
    actor,
    async (client) => {
      const app = await lockManaged(client, actor, baseId, appId);
      if (app.status !== "ok") return app;
      await client.query(
        `INSERT INTO base_app_bot_protection (app_id, workspace_id, base_id, protection, always_at_sign_in)
         VALUES ($1, $2, $3, $4, $5)
         ON CONFLICT (app_id) DO UPDATE SET protection = excluded.protection, always_at_sign_in = excluded.always_at_sign_in`,
        [
          app.id,
          app.workspaceId,
          baseId,
          protection === "workspace" ? null : protection,
          alwaysAtSignIn,
        ],
      );
      return { status: "changed" };
    },
  );
}

async function selectFormKeys(
  address: string,
): Promise<StoredTurnstileKeys | null> {
  const { rows } = await withPublicPool(() =>
    query<{ keys: StoredTurnstileKeys | null }>(
      "SELECT app.app_turnstile_public($1) AS keys",
      [address.toLowerCase()],
    ),
  );
  return rows[0]!.keys;
}

/** Whether the page of a public app may need the widget of Cloudflare, without a look at the secret. */
export const hasAppFormKeys = async (address: string): Promise<boolean> =>
  (await selectFormKeys(address)) !== null;

/**
 * The keys that protect the forms of a public app, by its address or id. Null where ALTCHA does, and for everything that
 * is no public app. With the secret: for the server alone.
 */
export const readAppFormKeys = async (
  address: string,
): Promise<TurnstileKeys | null> =>
  readTurnstileKeys(await selectFormKeys(address));
