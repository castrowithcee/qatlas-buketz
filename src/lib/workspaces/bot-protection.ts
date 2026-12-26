import type { Actor } from "@/lib/auth/actor";
import {
  checkTurnstileKeys,
  tellTurnstileKeys,
  type StoredTurnstileKeys,
  type TurnstileInput,
  type TurnstileKeysInfo,
  type WrongTurnstileKeys,
} from "@/lib/bot-protection";
import {
  isBotProtection,
  type BotProtection,
} from "@/lib/bot-protection/challenge";
import { withActingAccount } from "@/lib/db";
import type { VersionConflict } from "@/lib/db/version";
import type { AdministrationDenied } from "@/lib/permissions";
import { deniedFor, whole } from "./trash";

/**
 * How the forms and sign-ins of the apps of a workspace are protected against bots, and the keys of Cloudflare Turnstile
 * that all of them use. Needs workspace_settings.manage and a confirmed TOTP, never a token. What an app chooses for
 * itself is in src/lib/apps/bot-protection.ts.
 */

const purposeOf = (workspaceId: string) =>
  `turnstile-keys workspace ${workspaceId.toLowerCase()}`;

export type WorkspaceBotProtection = TurnstileKeysInfo & {
  /** What was chosen. Without keys it is ALTCHA in any case. */
  protection: BotProtection;
  /** Goes along with a change. */
  version: number;
};

export function getWorkspaceBotProtection(
  actor: Actor,
  workspaceId: string,
): Promise<
  ({ status: "ok" } & WorkspaceBotProtection) | { status: AdministrationDenied }
> {
  return withActingAccount(actor, async (client) => {
    const denied = await deniedFor(client, actor, workspaceId);
    if (denied) return { status: denied };
    const { rows } = await client.query<{
      protection: BotProtection;
      siteKey: string | null;
      isTest: boolean;
      version: number;
    }>(
      `SELECT protection, site_key AS "siteKey", is_test AS "isTest", version
         FROM workspace_bot_protection WHERE workspace_id = $1`,
      [workspaceId],
    );
    const { siteKey, isTest, ...chosen } = rows[0]!;
    const keys = siteKey === null ? null : { siteKey, isTest };
    return {
      status: "ok" as const,
      ...chosen,
      ...tellTurnstileKeys(purposeOf(workspaceId), keys),
    };
  });
}

type Changed = { status: "changed" } | VersionConflict;
type Denied = { status: AdministrationDenied };

/** Counts at once for every app that has not chosen for itself. */
export async function chooseWorkspaceBotProtection(
  actor: Actor,
  workspaceId: string,
  input: { protection: BotProtection; version: number },
): Promise<Changed | { status: "invalid" } | Denied> {
  if (!isBotProtection(input.protection)) return { status: "invalid" };
  return withActingAccount(actor, async (client) => {
    const denied = await deniedFor(client, actor, workspaceId);
    if (denied) return { status: denied };
    const { rows } = await client.query<{ result: Changed }>(
      "SELECT app.choose_bot_protection($1, $2, $3) AS result",
      [workspaceId, input.protection, whole(input.version)],
    );
    return rows[0]!.result;
  });
}

function changeKeys(
  actor: Actor,
  workspaceId: string,
  keys: (StoredTurnstileKeys & { isTest: boolean }) | null,
  version: number,
): Promise<Changed | Denied> {
  return withActingAccount(actor, async (client) => {
    const denied = await deniedFor(client, actor, workspaceId);
    if (denied) return { status: denied };
    const { rows } = await client.query<{ result: Changed }>(
      "SELECT app.change_turnstile_keys($1, $2, $3, $4, $5) AS result",
      [
        workspaceId,
        keys?.siteKey ?? null,
        keys?.encrypted ?? null,
        keys?.isTest ?? false,
        whole(version),
      ],
    );
    return rows[0]!.result;
  });
}

export type SaveWorkspaceTurnstileKeysResult =
  /** isTest: those that Cloudflare gives everybody for tests. They are kept, but stop nobody. */
  | { status: "saved"; isTest: boolean }
  | WrongTurnstileKeys
  | VersionConflict
  | Denied;

/**
 * Keeps the keys, also in place of others, only when Cloudflare knows the token with them. The first ones choose
 * Turnstile for the workspace as well.
 */
export async function saveWorkspaceTurnstileKeys(
  actor: Actor,
  workspaceId: string,
  { version, ...input }: TurnstileInput & { version: number },
): Promise<SaveWorkspaceTurnstileKeysResult> {
  // Before Cloudflare is asked, and that before the transaction of the change.
  const denied = await withActingAccount(actor, (client) =>
    deniedFor(client, actor, workspaceId),
  );
  if (denied) return { status: denied };
  const checked = await checkTurnstileKeys(purposeOf(workspaceId), input);
  if (checked.status !== "ok") return checked;
  const result = await changeKeys(actor, workspaceId, checked.keys, version);
  return result.status === "changed"
    ? { status: "saved", isTest: checked.keys.isTest }
    : result;
}

/** ALTCHA takes over at once, for the apps that have chosen Turnstile too. */
export const removeWorkspaceTurnstileKeys = (
  actor: Actor,
  workspaceId: string,
  { version }: { version: number },
): Promise<Changed | Denied> => changeKeys(actor, workspaceId, null, version);
