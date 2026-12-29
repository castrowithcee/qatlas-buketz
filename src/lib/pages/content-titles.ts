import type { PoolClient } from "pg";
import type { Actor } from "@/lib/auth/actor";
import {
  statusMark,
  type Color,
  type StatusCategory,
  type StatusMark,
} from "@/lib/catalogs/rules";
import {
  appAddressPath,
  basePath,
  boardPath,
  boardPicturePath,
  filePath,
  pagePath,
  projectPath,
  taskPath,
  teamspacePath,
} from "@/lib/auth/routes";
import { withActingAccount } from "@/lib/db";
import { pageSymbol, pageSymbolSql } from "@/lib/symbols/read";
import type { PageSymbol } from "@/lib/symbols/rules";
import { selectByShortId, toResolved } from "@/lib/tasks/short-id";
import type { Target } from "./collab";
import { listShortIds, listTargets } from "./collab/targets";
import { markdownToPage } from "./format/read";
import { MAX_SHORT_IDS, mayHaveShortId } from "./format/short-ids";
import { UUID, type PagePlace } from "./read";

/**
 * Row level security shows only what the actor may see. $2 is the place of the page. A kind without a
 * statement has no objects yet, so none of them can be seen.
 */
const TITLE_SQL: Partial<Record<Target["kind"], string>> = {
  page: `SELECT p.id, p.title, ${pageSymbolSql("p.id")} AS symbol, p.workspace_id AS workspace, p.place_id AS "placeId",
      pl.kind AS "placeKind", COALESCE(pr.name, ts.name, app.personal_name(p.place_id)) AS place
    FROM page p JOIN place pl ON pl.id = p.place_id
    LEFT JOIN project pr ON pr.id = p.place_id
    LEFT JOIN teamspace ts ON ts.id = p.place_id
    WHERE p.id = ANY ($1::uuid[])`,
  task: `SELECT t.id, t.title, s.name AS status, s.id AS "statusId", s.color AS "statusColor", t.workspace_id AS workspace,
      pr.id AS "placeId", pr.name AS place
    FROM task t
    LEFT JOIN task_status s ON s.id = t.status_id
    LEFT JOIN LATERAL (
      SELECT x.id, x.name FROM task_project tp JOIN project x ON x.id = tp.project_id
       WHERE tp.task_id = t.id ORDER BY x.id LIMIT 1) pr ON true
    WHERE t.id = ANY ($1::uuid[]) AND t.deleted_at IS NULL`,
  project: `SELECT id, name AS title, ${pageSymbolSql("project.id")} AS symbol,
      workspace_id AS workspace FROM project
    WHERE id = ANY ($1::uuid[])`,
  teamspace: `SELECT id, name AS title, ${pageSymbolSql("teamspace.id")} AS symbol,
      workspace_id AS workspace FROM teamspace
    WHERE id = ANY ($1::uuid[])`,
  base: `SELECT id, name AS title, ${pageSymbolSql("base.id")} AS symbol, workspace_id AS workspace
    FROM base WHERE id = ANY ($1::uuid[])`,
  board: `SELECT b.id, b.name AS title, ${pageSymbolSql("b.id")} AS symbol, b.workspace_id AS workspace,
      b.place_id AS "placeId", pl.kind AS "placeKind",
      COALESCE(pr.name, ts.name, app.personal_name(b.place_id)) AS place,
      h.revision || '-' || b.version AS state
    FROM board b JOIN board_head h ON h.board_id = b.id JOIN place pl ON pl.id = b.place_id
    LEFT JOIN project pr ON pr.id = b.place_id
    LEFT JOIN teamspace ts ON ts.id = b.place_id
    WHERE b.id = ANY ($1::uuid[]) AND b.deleted_at IS NULL`,
  file: `SELECT f.id, f.name AS title, f.workspace_id AS workspace, f.place_id AS "placeId",
      p.kind AS "placeKind"
    FROM file f JOIN place p ON p.id = f.place_id
    WHERE f.id = ANY ($1::uuid[])`,
  // Accounts have no row level security. Who sees a place sees the names of who else does.
  account: `SELECT id, name AS title FROM auth_user
    WHERE id = ANY ($1::uuid[]) AND id IN (SELECT app.accounts_with_permission($2, 'project.view'))`,
  // Whoever may open it sees nothing of its base. Only from pages of its own workspace.
  app: `SELECT a.id, a.name AS title, a.address, a.pages,
      json_build_object('icon', a.icon, 'color', a.color, 'imageId', NULL) AS symbol
    FROM app.apps_on_page($2, $1::uuid[]) a`,
};
/** Accounts are never noted as deleted for good. */
const PURGEABLE: Target["kind"][] = [
  "page",
  "task",
  "project",
  "teamspace",
  "file",
  "base",
  "app",
  "board",
];

/**
 * Title null: deleted for good. Only tasks have a status, only pages, tasks and boards a place. `href`
 * is the address in the interface.
 */
export type TargetTitle = Target & {
  title: string | null;
  status?: string;
  statusColor?: Color;
  statusMark?: StatusMark;
  place?: string;
  href?: string;
  /** Of a page, project, teamspace, base, app or board that has one. */
  symbol?: PageSymbol;
  /** Of a board: the address of its picture as it is now, which asks for the right to see it again. */
  picture?: string;
  /** Of an app: the ids of its pages that the actor gets. */
  pages?: string[];
};

type TitleRow = {
  symbol?: PageSymbol | null;
  id: string;
  title: string;
  status?: string | null;
  statusColor?: Color | null;
  statusId?: string | null;
  workspace?: string;
  placeId?: string | null;
  placeKind?: PagePlace["kind"] | null;
  place?: string | null;
  /** Of a board and its content. */
  state?: string;
  /** Of an app, as in app.apps_on_page. */
  address?: string;
  pages?: string[];
};

function hrefOf(
  kind: Target["kind"],
  row: TitleRow,
  from: string,
): string | undefined {
  const { id, workspace, placeId, placeKind } = row;
  if (kind === "app") return appAddressPath(row.address!);
  if (!workspace) return undefined;
  if (kind === "project") return projectPath(workspace, id);
  if (kind === "teamspace") return teamspacePath(workspace, id);
  if (kind === "base") return basePath(workspace, id);
  if (!placeId) return undefined;
  // From its own place a file opens there, from elsewhere among all files.
  if (kind === "file") {
    const place =
      placeId === from && placeKind ? { kind: placeKind, id: placeId } : null;
    return filePath(workspace, place, id);
  }
  if (kind === "task") return taskPath(workspace, placeId, id);
  if (!placeKind) return undefined;
  const place = { kind: placeKind, id: placeId };
  if (kind === "board") return boardPath(workspace, place, id);
  return kind === "page" ? pagePath(workspace, place, id) : undefined;
}

/** The sign of the status of each of these tasks, which follows from the catalog of its workspace. */
async function selectMarks(client: PoolClient, tasks: TitleRow[]) {
  const workspaces = [...new Set(tasks.map(({ workspace }) => workspace))];
  if (workspaces.length === 0) return null;
  const { rows } = await client.query<{
    id: string;
    workspace: string;
    active: boolean;
    category: StatusCategory;
  }>(
    `SELECT id, workspace_id AS workspace, active, category FROM task_status
      WHERE workspace_id = ANY ($1::uuid[]) ORDER BY position, id`,
    [workspaces],
  );
  return ({ statusId, workspace }: TitleRow) => {
    const own = rows.filter((status) => status.workspace === workspace);
    const status = own.find(({ id }) => id === statusId);
    return status && statusMark(own, status.id, status.category);
  };
}

/**
 * The tasks that short ids in a text of the workspace lead to, each under what was written. Left out alike are one
 * without a task, one whose task the actor does not see or cannot open, and one that fits several.
 */
async function selectShortIdTitles(
  client: PoolClient,
  placeId: string,
  shortIds: string[],
  workspaceId?: string,
): Promise<TargetTitle[]> {
  const asked = shortIds.slice(0, MAX_SHORT_IDS);
  const { rows } = await client.query<{ id: string }>(
    "SELECT COALESCE($2::uuid, (SELECT workspace_id FROM place WHERE id = $1)) AS id",
    [placeId, workspaceId ?? null],
  );
  // Without one they would be looked up in all workspaces.
  const workspace = rows[0]?.id;
  if (!workspace) return [];
  const found = await selectByShortId(client, asked, {
    workspaceId: workspace,
  });
  const tasks = asked.flatMap((id) => {
    const resolved = toResolved(found.get(id));
    return resolved.status === "found"
      ? [{ id, taskId: resolved.task.taskId }]
      : [];
  });
  if (tasks.length === 0) return [];
  const titles = await selectTitles(
    client,
    placeId,
    [...new Set(tasks.map(({ taskId }) => taskId))].map((id) => ({
      kind: "task",
      id,
    })),
  );
  const byTask = new Map(titles.map((it) => [it.id, it]));
  return tasks.flatMap(({ id, taskId }) => {
    const task = byTask.get(taskId);
    return task?.title && task.href ? [{ ...task, kind: "short_id", id }] : [];
  });
}

/**
 * The titles of those objects that the actor may see from a page in the place, one query per kind.
 * Whoever is in the workspace also learns which of the others are gone for good. `workspaceId`: of the place, for
 * whoever may not see the place itself.
 */
export async function selectTitles(
  client: PoolClient,
  placeId: string,
  targets: Target[],
  workspaceId?: string,
): Promise<TargetTitle[]> {
  const result: TargetTitle[] = [];
  for (const [kind, ofKind] of Map.groupBy(targets, ({ kind }) => kind)) {
    if (kind === "short_id") {
      const shortIds = ofKind.map(({ id }) => id);
      result.push(
        ...(await selectShortIdTitles(client, placeId, shortIds, workspaceId)),
      );
      continue;
    }
    const ids = ofKind.map(({ id }) => id).filter((id) => UUID.test(id));
    const statement = TITLE_SQL[kind];
    if (!statement || ids.length === 0) continue;
    const { rows } = await client.query<TitleRow>(
      statement,
      statement.includes("$2") ? [ids, placeId] : [ids],
    );
    const titles = new Map(rows.map((row) => [row.id, row]));
    const markOf = kind === "task" ? await selectMarks(client, rows) : null;
    for (const target of ofKind) {
      const row = titles.get(target.id.toLowerCase());
      if (!row) continue;
      const { title, status, place } = row;
      const href = hrefOf(kind, row, placeId);
      const symbol = pageSymbol(row.symbol ?? null);
      result.push({
        ...target,
        title,
        ...(status && { status }),
        ...(row.statusColor && { statusColor: row.statusColor }),
        ...(markOf && row.statusId && { statusMark: markOf(row) }),
        ...(place && { place }),
        ...(href && { href }),
        ...(symbol && { symbol }),
        ...(row.state && { picture: boardPicturePath(row.id, row.state) }),
        ...(row.pages && { pages: row.pages }),
      });
    }
    if (!PURGEABLE.includes(kind)) continue;
    const missing = ids.filter((id) => !titles.has(id.toLowerCase()));
    if (missing.length === 0) continue;
    const gone = await client.query<{ id: string }>(
      "SELECT id FROM purged WHERE id = ANY ($1::uuid[])",
      [missing],
    );
    const purged = new Set(gone.rows.map(({ id }) => id));
    for (const target of ofKind) {
      if (purged.has(target.id.toLowerCase())) {
        result.push({ ...target, title: null });
      }
    }
  }
  return result;
}

/** What Markdown texts, such as descriptions, refer to and whom they mention, with the short ids in them. */
export function targetsInTexts(texts: string[]): Target[] {
  const content = texts
    // Parsing is only worth it where one of them can be.
    .filter((text) => /:(ref|mention)/.test(text) || mayHaveShortId(text))
    .flatMap((text) => {
      const read = markdownToPage(text, "text");
      return read.ok ? (read.page.content ?? []) : [];
    });
  return [...listTargets(content), ...listShortIds(content)];
}

/** Keeps files that a content is about to name in their place until the transaction ends. */
export async function holdFiles(
  client: PoolClient,
  targets: Target[],
): Promise<void> {
  const files = targets
    .filter(({ kind, id }) => kind === "file" && UUID.test(id))
    .map(({ id }) => id);
  if (files.length > 0)
    await client.query("SELECT app.hold_files($1)", [files]);
}

/**
 * The first object that the actor may not see or that does not exist, without a difference. For the
 * transaction that adds the targets, after its locks of the tree and the page.
 */
export async function findHidden(
  client: PoolClient,
  placeId: string,
  targets: Target[],
): Promise<Target | undefined> {
  // Before the check: only a query that starts afterwards sees what the wait was for.
  await holdFiles(client, targets);
  const seen = await selectTitles(client, placeId, targets);
  const keyOf = ({ kind, id }: Target) => `${kind} ${id}`;
  const keys = new Set(seen.filter((it) => it.title !== null).map(keyOf));
  return targets.find((target) => !keys.has(keyOf(target)));
}

/** The titles of objects for an open page, which may name some that are not stored yet. */
export async function readTargetTitles(
  actor: Actor,
  pageId: string,
  targets: Target[],
): Promise<TargetTitle[]> {
  if (!UUID.test(pageId)) return [];
  return withActingAccount(actor, async (client) => {
    const { rows } = await client.query<{ placeId: string }>(
      `SELECT place_id AS "placeId" FROM page WHERE id = $1`,
      [pageId],
    );
    return rows[0] ? selectTitles(client, rows[0].placeId, targets) : [];
  });
}
