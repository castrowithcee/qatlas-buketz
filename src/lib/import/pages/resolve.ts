import type { PoolClient } from "pg";
import type { Resolved } from "./compare";
import type { ImportPlace } from "./job";

/** What the links of a collection point at in Qatlas One, as far as the actor sees it. */

/** An issue as an import of tasks names it: github:owner/repository and issue-12, or only 12. */
const parseIssue = (key: string) => {
  const at = key.lastIndexOf("#");
  return { source: key.slice("issue:".length, at), number: key.slice(at + 1) };
};

/**
 * The tasks of the workspace that came from the issues among the keys. One of the place itself comes
 * first. One that is hidden or in the trash is like one that does not exist, and missing here.
 */
export async function selectIssues(
  client: PoolClient,
  { workspaceId, placeId }: ImportPlace,
  keys: Iterable<string>,
): Promise<
  Map<string, Extract<Resolved, { id: string }> | { reason: "ambiguous" }>
> {
  const issues = [...new Set(keys)]
    .filter((key) => key.startsWith("issue:"))
    .map((key) => ({ key, ...parseIssue(key) }));
  if (issues.length === 0) return new Map();
  // The source writes owner and repository in any case.
  const { rows } = await client.query<{
    key: string;
    here: string[] | null;
    tasks: string[];
  }>(
    `SELECT k.key, array_agg(DISTINCT t.id::text) AS tasks,
            array_agg(DISTINCT t.id::text) FILTER (WHERE o.project_id = $2) AS here
       FROM unnest($3::text[], $4::text[], $5::text[]) AS k (key, source, number)
       JOIN task_origin o ON lower(o.source) = k.source
        AND lower(o.origin_id) IN (k.number, 'issue-' || k.number)
       JOIN task t ON t.id = o.task_id AND t.deleted_at IS NULL
      WHERE o.workspace_id = $1 AND o.kind = 'task'
      GROUP BY k.key`,
    [
      workspaceId,
      placeId,
      issues.map(({ key }) => key),
      issues.map(({ source }) => source),
      issues.map(({ number }) => number),
    ],
  );
  return new Map(
    rows.map(({ key, here, tasks }) => {
      const found = here ?? tasks;
      return [
        key,
        found.length === 1 ? { id: found[0]! } : { reason: "ambiguous" },
      ];
    }),
  );
}

/** The ids of what the keys name, without those that the actor does not see and those in the trash. */
export async function resolveTargets(
  client: PoolClient,
  place: ImportPlace,
  keys: ReadonlySet<string>,
): Promise<Map<string, string>> {
  const { rows } = await client.query<{ key: string; id: string }>(
    `SELECT o.kind || ':' || o.path AS key, COALESCE(p.id, f.id) AS id
       FROM page_import_origin o
       LEFT JOIN page p ON p.id = o.page_id
       LEFT JOIN file f ON f.id = o.file_id
      WHERE o.place_id = $1 AND o.source = $2 AND o.kind IN ('page', 'file')
        AND o.kind || ':' || o.path = ANY ($3::text[]) AND COALESCE(p.id, f.id) IS NOT NULL`,
    [place.placeId, place.source, [...keys]],
  );
  const issues = await selectIssues(client, place, keys);
  return new Map([
    ...rows.map(({ key, id }) => [key, id] as const),
    ...[...issues].flatMap(([key, found]) =>
      "id" in found ? [[key, found.id] as const] : [],
    ),
  ]);
}
