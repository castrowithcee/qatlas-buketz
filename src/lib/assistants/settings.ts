import type { PoolClient } from "pg";
import type { Actor } from "@/lib/auth/actor";
import { withActingAccount } from "@/lib/db";
import type { AdministrationDenied } from "@/lib/permissions";
import { ownerDenied } from "@/lib/shares/shared";
import { humanAccount, type Denied } from "@/lib/tokens";
import { PROVIDERS } from "./catalog";

/**
 * Which providers a workspace keeps out. That it holds is the database, where the scope of a connection is checked
 * (app.is_shut_out).
 */

export type ProviderAccess = {
  key: string;
  name: string;
  company: string;
  allowed: boolean;
};

export function getAssistantSettings(
  actor: Actor,
  workspaceId: string,
): Promise<
  | { status: "ok"; providers: ProviderAccess[] }
  | { status: AdministrationDenied }
> {
  return withActingAccount(actor, async (client) => {
    const denied = await ownerDenied(client, actor, workspaceId);
    if (denied) return { status: denied };
    const { rows } = await client.query<{ blocked: string[] }>(
      "SELECT blocked_assistants AS blocked FROM workspace_setting WHERE workspace_id = $1",
      [workspaceId],
    );
    const blocked = rows[0]!.blocked;
    return {
      status: "ok" as const,
      providers: PROVIDERS.map(({ key, name, company }) => ({
        ...{ key, name, company },
        allowed: !blocked.includes(key),
      })),
    };
  });
}

export type AllowAssistantResult = {
  status: "changed" | "unknown_assistant" | AdministrationDenied;
};

export function allowAssistant(
  actor: Actor,
  workspaceId: string,
  input: { provider: string; allowed: boolean },
): Promise<AllowAssistantResult> {
  return withActingAccount(actor, async (client) => {
    const denied = await ownerDenied(client, actor, workspaceId);
    if (denied) return { status: denied };
    if (!PROVIDERS.some(({ key }) => key === input.provider)) {
      return { status: "unknown_assistant" as const };
    }
    await client.query("SELECT app.change_assistant_access($1, $2, $3)", [
      workspaceId,
      input.provider,
      input.allowed === true,
    ]);
    return { status: "changed" as const };
  });
}

/** By id, for each workspace the account sees, the keys of the providers it keeps out. */
export async function selectBlockedAssistants(
  client: PoolClient,
): Promise<Record<string, string[]>> {
  const { rows } = await client.query<{ id: string; blocked: string[] }>(
    `SELECT workspace_id AS id, blocked_assistants AS blocked FROM workspace_setting
      WHERE cardinality(blocked_assistants) > 0`,
  );
  return Object.fromEntries(rows.map(({ id, blocked }) => [id, blocked]));
}

export async function listBlockedAssistants(
  headers: Headers,
): Promise<
  { status: "ok"; blocked: Record<string, string[]> } | { status: Denied }
> {
  const who = await humanAccount(headers);
  if (!who.ok) return { status: who.reason };
  return withActingAccount(who.actor, async (client) => ({
    status: "ok" as const,
    blocked: await selectBlockedAssistants(client),
  }));
}
