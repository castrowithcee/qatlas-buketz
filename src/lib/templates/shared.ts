import type { PoolClient } from "pg";
import type { Actor } from "@/lib/auth/actor";
import {
  clientWorkspaceAdministrationDenied,
  type AdministrationDenied,
} from "@/lib/permissions";
import type { VersionConflict } from "@/lib/db/version";
import { findBuiltIn } from "./built-in/lookup";
import { isPlaceTemplate, type TemplateKind, type TemplatePart } from "./rules";

export const UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const IDS = /[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}/gi;
/** All ids that are in the value, wherever they are. */
export const idsIn = (value: unknown): Set<string> =>
  new Set(
    (JSON.stringify(value).match(IDS) ?? []).map((id) => id.toLowerCase()),
  );

/** A place that the actor sees, for what is looked at from none. Whatever it sees, it sees from there. */
export async function selectAnyPlace(
  client: PoolClient,
  workspaceId: string,
): Promise<string> {
  const { rows } = await client.query<{ id: string }>(
    "SELECT id FROM place WHERE workspace_id = $1 ORDER BY kind = 'base', id LIMIT 1",
    [workspaceId],
  );
  return rows[0]?.id ?? workspaceId;
}

export async function isMember(
  client: PoolClient,
  workspaceId: string,
): Promise<boolean> {
  const { rows } = await client.query<{ member: boolean }>(
    "SELECT app.is_workspace_member($1) AS member",
    [workspaceId],
  );
  return rows[0]!.member;
}

/** What a template was or shall be saved from. */
export type TemplateSource = { kind: TemplateKind; id: string };

export type SourceAccess =
  | { status: "ok"; workspaceId: string; placeId: string }
  | {
      status:
        | "not_found"
        /** The actor does not manage the place of the original, or its token may not share what is in it. */
        | "forbidden";
    };

/** Whether the actor may let every member see what is in the original. The kind is the name of its table. */
export async function checkSource(
  client: PoolClient,
  { kind, id }: TemplateSource,
): Promise<SourceAccess> {
  const isPlace = isPlaceTemplate(kind);
  const { rows } = await client.query<{
    workspaceId: string;
    placeId: string;
    allowed: boolean;
  }>(
    `SELECT s.workspace_id AS "workspaceId", s.${isPlace ? "id" : "place_id"} AS "placeId",
            app.may_save_template(s.workspace_id, $2, s.id) AS allowed
       FROM ${kind} s WHERE s.id = $1 ${isPlace ? "" : "AND s.deleted_at IS NULL"}`,
    [id, kind],
  );
  if (!rows[0]) return { status: "not_found" };
  const { allowed, ...access } = rows[0];
  return allowed ? { status: "ok", ...access } : { status: "forbidden" };
}

/** Why somebody may not change a template. */
export type ChangeDenied = Exclude<ChangeAccess, { status: "ok" }>;

export type ChangeAccess =
  | {
      status: "ok";
      workspaceId: string;
      version: number;
      source: TemplateSource;
      withSubpages: boolean;
      leavesOut: TemplatePart[];
      withEntries: boolean;
    }
  | {
      status:
        | AdministrationDenied
        /** It comes with the app and nobody changes it. */
        | "built_in";
    };

/** Whether the actor may change the template: whoever saved it, and who administers the settings of the workspace. */
export async function checkChange(
  client: PoolClient,
  actor: Actor,
  templateId: string,
): Promise<ChangeAccess> {
  if (!UUID.test(templateId)) return { status: "not_found" };
  const { rows } = await client.query<{
    workspaceId: string;
    kind: TemplateKind;
    sourceId: string;
    withSubpages: boolean;
    leavesOut: TemplatePart[];
    withEntries: boolean;
    version: number;
    mayChange: boolean;
    isOwn: boolean;
  }>(
    `SELECT workspace_id AS "workspaceId", kind, source_id AS "sourceId", with_subpages AS "withSubpages",
            leaves_out AS "leavesOut", with_entries AS "withEntries", version,
            app.may_change_template(workspace_id, kind, created_by) AS "mayChange",
            created_by IS NOT DISTINCT FROM app.acting_account() AS "isOwn"
       FROM template WHERE id = $1`,
    [templateId],
  );
  if (!rows[0]) {
    const builtIn = await findBuiltIn(client, templateId);
    return { status: builtIn ? "built_in" : "not_found" };
  }
  const { kind, sourceId, mayChange, isOwn, ...template } = rows[0];
  if (!mayChange) return { status: "forbidden" };
  // Like everything else that administers a workspace.
  const denied = isOwn
    ? null
    : await clientWorkspaceAdministrationDenied(
        client,
        actor,
        template.workspaceId,
        "workspace_settings.manage",
      );
  if (denied) return { status: denied };
  return { status: "ok", ...template, source: { kind, id: sourceId } };
}

/** As lockVersion, for a row that may just have been deleted for good. After checkChange. */
export async function lockTemplate(
  client: PoolClient,
  templateId: string,
  expected: number,
): Promise<VersionConflict | { status: "not_found" } | null> {
  const { rows } = await client.query<{ version: number }>(
    "SELECT version FROM template WHERE id = $1 FOR UPDATE",
    [templateId],
  );
  if (!rows[0]) return { status: "not_found" };
  const { version } = rows[0];
  return version === expected
    ? null
    : { status: "version_conflict", currentVersion: version };
}
