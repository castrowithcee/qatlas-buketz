import type { PoolClient } from "pg";
import { z } from "zod";
import type { Actor } from "@/lib/auth/actor";
import { withActingAccount } from "@/lib/db";
import {
  clientWorkspaceAdministrationDenied,
  type AdministrationDenied,
} from "@/lib/permissions";
import { recordChange } from "@/lib/sync";
import { normalizeWorkspaceName } from "./name";

/**
 * The name of a workspace. Only an owner (places.manage) with confirmed TOTP, never a token.
 */

async function deniedFor(
  client: Pick<PoolClient, "query">,
  actor: Actor,
  workspaceId: string,
): Promise<AdministrationDenied | null> {
  const denied = await clientWorkspaceAdministrationDenied(
    client,
    actor,
    workspaceId,
    "places.manage",
  );
  return denied ?? (actor.tokenId === undefined ? null : "forbidden");
}

async function selectName(
  client: Pick<PoolClient, "query">,
  workspaceId: string,
) {
  const { rows } = await client.query<{ name: string; version: number }>(
    "SELECT name, version FROM workspace WHERE id = $1",
    [workspaceId],
  );
  return rows[0]!;
}

export function getWorkspaceName(
  actor: Actor,
  workspaceId: string,
): Promise<
  | { status: "ok"; name: string; version: number }
  | { status: AdministrationDenied }
> {
  return withActingAccount(actor, async (client) => {
    const denied = await deniedFor(client, actor, workspaceId);
    if (denied) return { status: denied };
    return {
      status: "ok" as const,
      ...(await selectName(client, workspaceId)),
    };
  });
}

export type RenameWorkspaceResult =
  | {
      status: "changed";
      workspace: { id: string; name: string; version: number };
    }
  | { status: "invalid_name" }
  | {
      status: "version_conflict";
      currentVersion: number;
      currentName: string;
    }
  | { status: AdministrationDenied };

export async function renameWorkspace(
  actor: Actor,
  workspaceId: string,
  input: { name: string; version: number },
): Promise<RenameWorkspaceResult> {
  return withActingAccount<RenameWorkspaceResult>(actor, async (client) => {
    const denied = await deniedFor(client, actor, workspaceId);
    if (denied) return { status: denied };
    const name = normalizeWorkspaceName(input.name);
    if (!name) return { status: "invalid_name" };
    // Checked in the statement itself: a row lock FOR UPDATE would block every insert that refers
    // to the workspace and can deadlock with recordChange.
    const updated = await client.query<{ version: number }>(
      "UPDATE workspace SET name = $2 WHERE id = $1 AND version = $3 RETURNING version",
      [workspaceId, name, z.int32().safeParse(input.version).data ?? null],
    );
    const version = updated.rows[0]?.version;
    if (version === undefined) {
      const current = await selectName(client, workspaceId);
      return {
        status: "version_conflict",
        currentVersion: current.version,
        currentName: current.name,
      };
    }
    await recordChange(client, {
      workspaceId,
      projectId: null,
      objectType: "workspace",
      objectId: workspaceId,
      kind: "upsert",
      version,
    });
    return {
      status: "changed",
      workspace: { id: workspaceId, name, version },
    };
  });
}
