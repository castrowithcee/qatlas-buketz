import { randomUUID } from "node:crypto";
import type { PoolClient } from "pg";
import type { Actor } from "@/lib/auth/actor";
import { withActingAccount } from "@/lib/db";
import { lockVersion, type VersionConflict } from "@/lib/db/version";
import {
  clientWorkspaceAdministrationDenied,
  type AdministrationDenied,
} from "@/lib/permissions";
import { recordChange } from "@/lib/sync";
import {
  normalizeSynonymTerms,
  SYNONYM_MAX_TERMS,
  SYNONYM_TERM_MAX_LENGTH,
} from "./synonym-rules";

export { normalizeSynonymTerms, SYNONYM_MAX_TERMS, SYNONYM_TERM_MAX_LENGTH };

/**
 * Words that stand for each other in a workspace: whoever searches for one finds the others too, in
 * the objects of this workspace. Every member reads them, changing them needs
 * workspace_catalog.manage and a confirmed TOTP. The search reads them itself, so a change counts at
 * once.
 */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type Synonym = { id: string; terms: string[]; version: number };

/** Sort key of the last entry of a page. */
export type SynonymCursor = { createdAt: string; id: string };
export type SynonymPage = {
  items: Synonym[];
  /** Where the next page starts; null on the last page. */
  next: SynonymCursor | null;
};

/**
 * The synonyms of a workspace in the order they were added, all of them without a limit. Null when
 * the actor is no member of the workspace or its token does not reach it.
 */
export function listSynonymsPage(
  actor: Actor,
  workspaceId: string,
  input: { limit: number | null; after: SynonymCursor | null },
): Promise<SynonymPage | null> {
  if (!UUID.test(workspaceId)) return Promise.resolve(null);
  return withActingAccount(actor, async (client) => {
    const member = await client.query<{ allowed: boolean }>(
      "SELECT app.is_workspace_member($1) AS allowed",
      [workspaceId],
    );
    if (!member.rows[0]?.allowed) return null;
    // One extra row tells whether another page follows.
    const result = await client.query<Synonym & { createdAt: string }>(
      `SELECT id, to_json(terms) AS terms, version,
              to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "createdAt"
         FROM search_synonym
        WHERE workspace_id = $1
          AND ($2::timestamptz IS NULL OR (created_at, id) > ($2::timestamptz, $3::uuid))
        ORDER BY created_at, id
        LIMIT $4`,
      [
        workspaceId,
        input.after?.createdAt ?? null,
        input.after?.id ?? null,
        input.limit === null ? null : input.limit + 1,
      ],
    );
    const page = result.rows.slice(0, input.limit ?? undefined);
    const last = page.at(-1);
    return {
      items: page.map(({ id, terms, version }) => ({ id, terms, version })),
      next:
        result.rows.length > page.length && last
          ? { createdAt: last.createdAt, id: last.id }
          : null,
    };
  });
}

async function selectSynonym(
  client: PoolClient,
  workspaceId: string,
  id: string,
): Promise<Synonym | null> {
  const result = await client.query<Synonym>(
    `SELECT id, to_json(terms) AS terms, version FROM search_synonym
      WHERE workspace_id = $1 AND id = $2`,
    [workspaceId, id],
  );
  return result.rows[0] ?? null;
}

const record = (
  client: PoolClient,
  workspaceId: string,
  { id, version }: Synonym,
  kind: "upsert" | "delete",
) =>
  recordChange(client, {
    workspaceId,
    projectId: null,
    objectType: "search_synonym",
    objectId: id,
    kind,
    version,
  });

const denied = (client: PoolClient, actor: Actor, workspaceId: string) =>
  clientWorkspaceAdministrationDenied(
    client,
    actor,
    workspaceId,
    "workspace_catalog.manage",
  );

/** For the terms as JSON in $2. */
const TERMS_SQL = "ARRAY(SELECT jsonb_array_elements_text($2::jsonb))";

export type CreateSynonymResult =
  | { status: "created"; synonym: Synonym }
  | { status: AdministrationDenied | "invalid_terms" };

export async function createSynonym(
  actor: Actor,
  workspaceId: string,
  input: string[],
): Promise<CreateSynonymResult> {
  const terms = normalizeSynonymTerms(input);
  if (!terms) return { status: "invalid_terms" };
  return withActingAccount(actor, async (client) => {
    const refused = await denied(client, actor, workspaceId);
    if (refused) return { status: refused };
    const id = randomUUID();
    // The trigger sets the keys.
    await client.query(
      `INSERT INTO search_synonym (id, workspace_id, terms, keys, created_at)
       VALUES ($1, $3, ${TERMS_SQL}, '{}', clock_timestamp())`,
      [id, JSON.stringify(terms), workspaceId],
    );
    const synonym = (await selectSynonym(client, workspaceId, id))!;
    await record(client, workspaceId, synonym, "upsert");
    return { status: "created" as const, synonym };
  });
}

export type ChangeSynonymResult =
  | { status: "changed"; synonym: Synonym }
  | { status: AdministrationDenied | "invalid_terms" }
  | VersionConflict;

/** Replaces the terms. */
export async function changeSynonym(
  actor: Actor,
  workspaceId: string,
  id: string,
  input: { terms: string[]; version: number },
): Promise<ChangeSynonymResult> {
  const terms = normalizeSynonymTerms(input.terms);
  if (!terms) return { status: "invalid_terms" };
  if (!UUID.test(id)) return { status: "not_found" };
  return withActingAccount(actor, async (client) => {
    const refused = await denied(client, actor, workspaceId);
    if (refused) return { status: refused };
    if (!(await selectSynonym(client, workspaceId, id))) {
      return { status: "not_found" as const };
    }
    const conflict = await lockVersion(
      client,
      "search_synonym",
      id,
      input.version,
    );
    if (conflict) return conflict;
    await client.query(
      `UPDATE search_synonym SET terms = ${TERMS_SQL} WHERE id = $1`,
      [id, JSON.stringify(terms)],
    );
    const synonym = (await selectSynonym(client, workspaceId, id))!;
    await record(client, workspaceId, synonym, "upsert");
    return { status: "changed" as const, synonym };
  });
}

export type DeleteSynonymResult =
  { status: "deleted" | AdministrationDenied } | VersionConflict;

export async function deleteSynonym(
  actor: Actor,
  workspaceId: string,
  id: string,
  version: number,
): Promise<DeleteSynonymResult> {
  if (!UUID.test(id)) return { status: "not_found" };
  return withActingAccount(actor, async (client) => {
    const refused = await denied(client, actor, workspaceId);
    if (refused) return { status: refused };
    const synonym = await selectSynonym(client, workspaceId, id);
    if (!synonym) return { status: "not_found" as const };
    const conflict = await lockVersion(client, "search_synonym", id, version);
    if (conflict) return conflict;
    await client.query("DELETE FROM search_synonym WHERE id = $1", [id]);
    await record(client, workspaceId, synonym, "delete");
    return { status: "deleted" as const };
  });
}
