import type { PoolClient } from "pg";
import { getSessionFor } from "@/lib/auth/access";
import { accountActor, type Actor } from "@/lib/auth/actor";
import {
  confirmTotpCode,
  type CodeConfirmation,
} from "@/lib/auth/confirm-code";
import { withActingAccount } from "@/lib/db";
import {
  clientWorkspaceAdministrationDenied,
  type AdministrationDenied,
} from "@/lib/permissions";
import { instant } from "@/lib/tasks/sql";
import { hasBearerCredential } from "@/lib/tokens";

/**
 * Deletes a workspace and takes it back. Deleted, nobody reaches anything in it, and an owner can take it
 * back until its time is over, see app.workspace_deletion_until. Only for an owner in person: a Bearer
 * header is rejected even when a cookie comes along. The functions in the database check the same once
 * more, but for the code.
 */

type NotInPerson = "unauthenticated" | "token_not_allowed";

async function inPerson(headers: Headers): Promise<Actor | NotInPerson> {
  if (hasBearerCredential(headers)) return "token_not_allowed";
  const session = await getSessionFor(headers);
  return session ? accountActor(session.user.id) : "unauthenticated";
}

/** Null: it is. Without a workspace it has gone since it was asked who may do this. */
async function nameDenied(
  client: Pick<PoolClient, "query">,
  workspaceId: string,
  name: string,
): Promise<"name_mismatch" | "not_found" | null> {
  const { rows } = await client.query<{ named: boolean }>(
    "SELECT name = $2 AS named FROM workspace WHERE id = $1",
    [workspaceId, name],
  );
  if (!rows[0]) return "not_found";
  return rows[0].named ? null : "name_mismatch";
}

export type DeleteWorkspaceResult =
  | { status: "deleted" }
  | { status: NotInPerson | AdministrationDenied | "name_mismatch" }
  | Exclude<CodeConfirmation, { status: "confirmed" }>;

/** name: exactly that of the workspace. code: of the authenticator app, a new one each time. */
export async function deleteWorkspace(
  headers: Headers,
  workspaceId: string,
  input: { name: string; code: string },
): Promise<DeleteWorkspaceResult> {
  const actor = await inPerson(headers);
  if (typeof actor === "string") return { status: actor };
  // Before the code, so that a wrong name does not use it up.
  const refused = await withActingAccount(
    actor,
    async (client) =>
      (await clientWorkspaceAdministrationDenied(
        client,
        actor,
        workspaceId,
        "places.manage",
      )) ?? (await nameDenied(client, workspaceId, input.name)),
  );
  if (refused) return { status: refused };
  const confirmation = await confirmTotpCode(headers, input.code);
  if (confirmation.status !== "confirmed") return confirmation;
  return withActingAccount(actor, async (client) => {
    const { rows } = await client.query<{
      status: "deleted" | AdministrationDenied | "name_mismatch";
    }>("SELECT app.delete_workspace($1, $2) AS status", [
      workspaceId,
      input.name,
    ]);
    return { status: rows[0]!.status };
  });
}

export type RestoreWorkspaceResult = {
  /** expired: its time is over, or it is being deleted for good already. */
  status:
    | "restored"
    | "expired"
    | NotInPerson
    | Exclude<AdministrationDenied, "forbidden">;
};

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

/** For every owner of it. Whoever is none learns nothing about the workspace. */
export async function restoreWorkspace(
  headers: Headers,
  workspaceId: string,
): Promise<RestoreWorkspaceResult> {
  const actor = await inPerson(headers);
  if (typeof actor === "string") return { status: actor };
  if (!UUID.test(workspaceId)) return { status: "not_found" };
  return withActingAccount(actor, async (client) => {
    const { rows } = await client.query<RestoreWorkspaceResult>(
      "SELECT app.restore_workspace($1) AS status",
      [workspaceId],
    );
    return rows[0]!;
  });
}

export type DeletedWorkspace = {
  id: string;
  name: string;
  deletedAt: string;
  restorableUntil: string;
};

/** What the account can still take back, the last one first. Empty for a token. */
export function listDeletedWorkspaces(
  actor: Actor,
): Promise<DeletedWorkspace[]> {
  return withActingAccount(actor, async (client) => {
    const { rows } = await client.query<DeletedWorkspace>(
      `SELECT id, name, ${instant("deleted_at")} AS "deletedAt",
              ${instant("deleted_until")} AS "restorableUntil"
         FROM app.own_deleted_workspaces()
        WHERE restorable
        ORDER BY deleted_at DESC, id`,
    );
    return rows;
  });
}
