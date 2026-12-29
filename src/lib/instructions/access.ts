import type { PoolClient } from "pg";
import type { Actor } from "@/lib/auth/actor";
import {
  clientHasProjectPermission,
  type AdministrationDenied,
} from "@/lib/permissions";
import { deniedFor } from "@/lib/workspaces/trash";

/** What the text belongs to. The names are those of the sources that an agent gets. */
export type InstructionsTarget = {
  kind: "workspace" | "project" | "agent";
  id: string;
};

export type InstructionsDenied = {
  status: "not_found" | "forbidden" | "totp_required";
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Members read those of a workspace or project. Those of an agent its account in person and the agent itself, and those
 * of an agent of the workspace whoever manages it, too, with a confirmed second factor.
 */
export async function mayRead(
  client: PoolClient,
  actor: Actor,
  { kind, id }: InstructionsTarget,
): Promise<boolean> {
  if (!UUID.test(id)) return false;
  if (kind === "project") {
    return clientHasProjectPermission(client, id, "project.view");
  }
  const { rows } = await client.query<{ allowed: boolean }>(
    kind === "workspace"
      ? "SELECT app.is_workspace_member($1) AS allowed"
      : // The policies show a token no agent but its own, and only a person those it manages.
        `SELECT EXISTS (SELECT 1 FROM agent WHERE id = $1 AND deleted_at IS NULL
                           AND (user_id = $2 OR user_id IN (SELECT app.managed_agent_accounts()))) AS allowed`,
    kind === "workspace" ? [id] : [id, actor.accountId],
  );
  return rows[0]!.allowed;
}

/** Null when the actor may write. Only in person: with a token one agent would direct those of others. */
export async function changeDenied(
  client: PoolClient,
  actor: Actor,
  target: InstructionsTarget,
): Promise<AdministrationDenied | null> {
  if (!(await mayRead(client, actor, target))) return "not_found";
  if (actor.tokenId !== undefined) return "forbidden";
  switch (target.kind) {
    case "workspace":
      return deniedFor(client, actor, target.id);
    case "project":
      return (await clientHasProjectPermission(
        client,
        target.id,
        "project.manage",
      ))
        ? null
        : "forbidden";
    case "agent":
      return null;
  }
}

/** Null when the actor may see who wrote what and when. A project decides that with the history of its tasks. */
export async function versionsDenied(
  client: PoolClient,
  actor: Actor,
  target: InstructionsTarget,
): Promise<AdministrationDenied | null> {
  if (target.kind !== "project") return changeDenied(client, actor, target);
  if (!(await mayRead(client, actor, target))) return "not_found";
  return (await clientHasProjectPermission(
    client,
    target.id,
    "project.history",
  ))
    ? null
    : "forbidden";
}
