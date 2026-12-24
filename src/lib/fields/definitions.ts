import type { PoolClient } from "pg";
import type { Actor } from "@/lib/auth/actor";
import {
  clientHasProjectPermission,
  clientWorkspaceAdministrationDenied,
  type AdministrationDenied,
} from "@/lib/permissions";
import { recordChange } from "@/lib/sync";
import type { FieldType } from "./value";

/** What the operations on definitions share. Internal, index.ts exports only the type Field. */

export const UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type Field = {
  id: string;
  /** The only project that can use the field; null for a field of the workspace. */
  projectId: string | null;
  name: string;
  /** Empty without one. */
  description: string;
  type: FieldType;
  archived: boolean;
  version: number;
};

export const FIELD_COLUMNS = `f.id, f.project_id AS "projectId", f.name, f.description, f.type, f.archived, f.version`;

export async function selectField(
  client: PoolClient,
  workspaceId: string,
  fieldId: string,
): Promise<Field | null> {
  if (!UUID.test(workspaceId) || !UUID.test(fieldId)) return null;
  const result = await client.query<Field>(
    `SELECT ${FIELD_COLUMNS} FROM field_definition f WHERE f.workspace_id = $1 AND f.id = $2`,
    [workspaceId, fieldId],
  );
  return result.rows[0] ?? null;
}

/** Why the actor may not manage a definition of this scope that it sees. */
export async function managementDenied(
  client: PoolClient,
  actor: Actor,
  workspaceId: string,
  projectId: string | null,
): Promise<AdministrationDenied | null> {
  if (projectId === null) {
    return clientWorkspaceAdministrationDenied(
      client,
      actor,
      workspaceId,
      "workspace_catalog.manage",
    );
  }
  return (await clientHasProjectPermission(client, projectId, "project.manage"))
    ? null
    : "forbidden";
}

export function record(
  client: PoolClient,
  objectType: "field_definition" | "field_option" | "project_field",
  workspaceId: string,
  projectId: string | null,
  object: { id: string; version: number },
): Promise<void> {
  return recordChange(client, {
    workspaceId,
    projectId,
    objectType,
    objectId: object.id,
    kind: "upsert",
    version: object.version,
  });
}
