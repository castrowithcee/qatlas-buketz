import type { PoolClient } from "pg";
import type { Actor } from "@/lib/auth/actor";
import { withActingAccount } from "@/lib/db";
import type { Target } from "./collab";
import { UUID } from "./read";

/**
 * Row level security shows only what the actor may see. A kind without a statement has no objects
 * yet, so none of them can be seen.
 */
const TITLE_SQL: Partial<Record<Target["kind"], string>> = {
  page: "SELECT id, title FROM page WHERE id = ANY ($1::uuid[])",
  task: "SELECT id, title FROM task WHERE id = ANY ($1::uuid[]) AND deleted_at IS NULL",
  project: "SELECT id, name AS title FROM project WHERE id = ANY ($1::uuid[])",
  teamspace:
    "SELECT id, name AS title FROM teamspace WHERE id = ANY ($1::uuid[])",
  file: "SELECT id, name AS title FROM file WHERE id = ANY ($1::uuid[])",
};
/** Accounts have no row level security. Who sees a place sees the names of who else does. */
const ACCOUNT_SQL = `SELECT id, name AS title FROM auth_user
  WHERE id = ANY ($1::uuid[]) AND id IN (SELECT app.accounts_with_permission($2, 'project.view'))`;

/** The titles of those objects that the actor may see from a page in the place, one query per kind. */
export async function selectTitles(
  client: PoolClient,
  placeId: string,
  targets: Target[],
): Promise<(Target & { title: string })[]> {
  const result: (Target & { title: string })[] = [];
  for (const [kind, ofKind] of Map.groupBy(targets, ({ kind }) => kind)) {
    const ids = ofKind.map(({ id }) => id).filter((id) => UUID.test(id));
    const statement = kind === "account" ? ACCOUNT_SQL : TITLE_SQL[kind];
    if (!statement || ids.length === 0) continue;
    const { rows } = await client.query<{ id: string; title: string }>(
      statement,
      kind === "account" ? [ids, placeId] : [ids],
    );
    const titles = new Map(rows.map(({ id, title }) => [id, title]));
    for (const target of ofKind) {
      const title = titles.get(target.id.toLowerCase());
      if (title !== undefined) result.push({ ...target, title });
    }
  }
  return result;
}

/** The first object that the actor may not see or that does not exist, without a difference. */
export async function findHidden(
  client: PoolClient,
  placeId: string,
  targets: Target[],
): Promise<Target | undefined> {
  const seen = await selectTitles(client, placeId, targets);
  const keyOf = ({ kind, id }: Target) => `${kind} ${id}`;
  const keys = new Set(seen.map(keyOf));
  return targets.find((target) => !keys.has(keyOf(target)));
}

/** The titles of objects for an open page, which may name some that are not stored yet. */
export async function readTargetTitles(
  actor: Actor,
  pageId: string,
  targets: Target[],
): Promise<(Target & { title: string })[]> {
  if (!UUID.test(pageId)) return [];
  return withActingAccount(actor, async (client) => {
    const { rows } = await client.query<{ placeId: string }>(
      `SELECT place_id AS "placeId" FROM page WHERE id = $1`,
      [pageId],
    );
    return rows[0] ? selectTitles(client, rows[0].placeId, targets) : [];
  });
}
