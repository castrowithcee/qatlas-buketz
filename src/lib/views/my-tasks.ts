import { createHash, randomUUID } from "node:crypto";
import type { PoolClient } from "pg";
import { loadMyTasks } from "@/app/(app)/workspaces/[id]/aufgaben/data";
import { withPeopleOf } from "@/app/(app)/workspaces/[id]/projekte/[projectId]/aufgaben/list-data";
import { viewQuery } from "@/app/(app)/workspaces/[id]/projekte/[projectId]/aufgaben/view-options";
import type { Actor } from "@/lib/auth/actor";
import { withActingAccount } from "@/lib/db";
import { positionBehind } from "@/lib/db/position";
import { lockVersion, type VersionConflict } from "@/lib/db/version";
import { resolveOptions, type IgnoredPart } from "./content";
import {
  myViewOptionsSchema,
  normalizeViewName,
  type Presentation,
  type StoredViewOptions,
} from "./rules";
import {
  insertView,
  lockViewOrder,
  reaches,
  selectView,
  selectViewsSql,
  UUID,
  type TaskViewCursor,
} from "./workspace";

/**
 * Saved views of the tasks assigned to the account in a workspace, personal like those of the task
 * list, but without entries in the changes. As long as the account has none, the given ones stand
 * here. Changing one of them, or adding a view, first stores all of them.
 */

export type MyView = {
  id: string;
  name: string;
  presentation: Presentation;
  options: StoredViewOptions;
  /** One of the given views that the account has not changed yet. */
  given: boolean;
  version: number;
};

const GIVEN: {
  key: string;
  name: string;
  presentation: Presentation;
  options: Partial<StoredViewOptions>;
}[] = [
  {
    key: "open",
    name: "Offen",
    presentation: "list",
    options: { group: "deadline", sort: "deadline" },
  },
  {
    key: "closed",
    name: "Abgeschlossen",
    presentation: "list",
    options: {
      group: "keine",
      sort: "geaendert",
      descending: true,
      filters: { zeige: ["nur-abgeschlossene"] },
    },
  },
  {
    key: "projects",
    name: "Nach Projekt",
    presentation: "board",
    options: { group: "keine", sort: "deadline", columns: "projekt" },
  },
  {
    key: "all",
    name: "Alle",
    presentation: "table",
    options: {
      group: "keine",
      sort: "deadline",
      filters: { zeige: ["erledigt", "verworfen"] },
    },
  },
];

// The same for every request, and another for each account: the table has one id space.
function givenId(actor: Actor, workspaceId: string, key: string): string {
  const hex = createHash("sha256")
    .update(`my_tasks:${workspaceId.toLowerCase()}:${actor.accountId}:${key}`)
    .digest("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-5${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

export const givenViews = (actor: Actor, workspaceId: string): MyView[] =>
  GIVEN.map(({ key, name, presentation, options }) => ({
    id: givenId(actor, workspaceId, key),
    name,
    presentation,
    options: myViewOptionsSchema.parse(options),
    given: true,
    version: 1,
  }));

const isGiven = (actor: Actor, workspaceId: string, id: string) =>
  givenViews(actor, workspaceId).some((view) => view.id === id);

type StoredRow = Omit<MyView, "given"> & { position: string };

const toView = (
  actor: Actor,
  workspaceId: string,
  { id, name, presentation, options, version }: StoredRow,
): MyView => ({
  id,
  name,
  presentation,
  options,
  given: version === 1 && isGiven(actor, workspaceId, id),
  version,
});

/** The stored views in their order, `limit` of them behind a position when asked for a page. */
async function stored(
  client: PoolClient,
  actor: Actor,
  workspaceId: string,
  page: { after: TaskViewCursor | null; limit: number | null } = {
    after: null,
    limit: null,
  },
): Promise<StoredRow[]> {
  const result = await client.query<StoredRow>(
    `${selectViewsSql("my_tasks")}
        AND ($3::numeric IS NULL OR (position, id) > ($3::numeric, $4::uuid))
      ORDER BY workspace_view.position, id LIMIT $5`,
    [
      workspaceId,
      actor.accountId,
      page.after?.position ?? null,
      page.after?.id ?? null,
      page.limit,
    ],
  );
  return result.rows;
}

/** The given views with the positions they get once they are stored. */
const givenRows = (actor: Actor, workspaceId: string): StoredRow[] =>
  givenViews(actor, workspaceId).map((view, at) => ({
    ...view,
    position: String(at + 1),
  }));

/** The view as the account has it, stored or not. */
async function findView(
  client: PoolClient,
  actor: Actor,
  workspaceId: string,
  viewId: string,
): Promise<MyView | null> {
  if (!UUID.test(viewId) || !(await reaches(client, workspaceId))) return null;
  const id = viewId.toLowerCase();
  const rows = await stored(client, actor, workspaceId);
  const known = rows.length > 0 ? rows : givenRows(actor, workspaceId);
  const row = known.find((view) => view.id === id);
  return row ? toView(actor, workspaceId, row) : null;
}

/** Stores the given views unless the account has views. Takes the lock on their order. */
async function keepGiven(
  client: PoolClient,
  actor: Actor,
  workspaceId: string,
): Promise<void> {
  await lockViewOrder(client, actor, workspaceId);
  if ((await stored(client, actor, workspaceId)).length > 0) return;
  for (const { id, name, presentation, options } of givenViews(
    actor,
    workspaceId,
  )) {
    await insertView(client, actor, workspaceId, {
      id,
      kind: "my_tasks",
      name,
      presentation,
      options,
    });
  }
}

/** The view to change, stored by now; null when there is none of the account. */
async function toChange(
  client: PoolClient,
  actor: Actor,
  workspaceId: string,
  viewId: string,
) {
  if (!UUID.test(viewId) || !(await reaches(client, workspaceId))) return null;
  const id = viewId.toLowerCase();
  if (isGiven(actor, workspaceId, id)) {
    await keepGiven(client, actor, workspaceId);
  } else {
    await lockViewOrder(client, actor, workspaceId);
  }
  return selectView(client, actor, workspaceId, id, "my_tasks");
}

/** The views in their order; null when the account does not reach the workspace. */
export function listMyViews(
  actor: Actor,
  workspaceId: string,
): Promise<MyView[] | null> {
  return withActingAccount(actor, async (client) => {
    if (!(await reaches(client, workspaceId))) return null;
    const rows = await stored(client, actor, workspaceId);
    return rows.length > 0
      ? rows.map((row) => toView(actor, workspaceId, row))
      : givenViews(actor, workspaceId);
  });
}

/** listMyViews page by page. */
export function listMyViewsPage(
  actor: Actor,
  workspaceId: string,
  { limit, after }: { limit: number; after: TaskViewCursor | null },
): Promise<{ items: MyView[]; next: TaskViewCursor | null } | null> {
  return withActingAccount(actor, async (client) => {
    if (!(await reaches(client, workspaceId))) return null;
    let rows = await stored(client, actor, workspaceId, {
      after,
      limit: limit + 1,
    });
    if (
      rows.length === 0 &&
      (!after || (await stored(client, actor, workspaceId)).length === 0)
    ) {
      rows = givenRows(actor, workspaceId).filter(
        ({ position }) => !after || Number(position) > Number(after.position),
      );
    }
    const page = rows.slice(0, limit);
    const last = page.at(-1);
    return {
      items: page.map((row) => toView(actor, workspaceId, row)),
      next:
        last && rows.length > limit
          ? { position: last.position, id: last.id }
          : null,
    };
  });
}

/** The view as it opens for the account: what no longer exists is left out and named. */
export async function resolveMyView(
  actor: Actor,
  workspaceId: string,
  viewId: string,
) {
  const view = await withActingAccount(actor, (client) =>
    findView(client, actor, workspaceId, viewId),
  );
  const loaded = view && (await loadMyTasks(actor, workspaceId));
  if (!view || !loaded) return null;
  const { options, ignored } = resolveOptions(
    view.options,
    await withPeopleOf(actor, loaded.source, [view.options.filters]),
  );
  const query = viewQuery({ ...options, presentation: view.presentation });
  return { view, options, query, ignored };
}

type InvalidOptions = {
  status: "invalid_options";
  /** The parts the page does not offer, none when the shape is wrong. */
  ignored: IgnoredPart[];
};
type Refused = InvalidOptions | { status: "invalid_name" | "not_found" };

/** New content is taken only when the display options of the page understand all of it. */
async function checkOptions(
  actor: Actor,
  workspaceId: string,
  input: unknown,
): Promise<
  | { status: "ok"; options: StoredViewOptions }
  | InvalidOptions
  | { status: "not_found" }
> {
  const parsed = myViewOptionsSchema.safeParse(input);
  if (!parsed.success) return { status: "invalid_options", ignored: [] };
  const loaded = await loadMyTasks(actor, workspaceId);
  if (!loaded) return { status: "not_found" };
  const { ignored } = resolveOptions(
    parsed.data,
    await withPeopleOf(actor, loaded.source, [parsed.data.filters]),
  );
  return ignored.length > 0
    ? { status: "invalid_options", ignored }
    : { status: "ok", options: parsed.data };
}

export async function createMyView(
  actor: Actor,
  workspaceId: string,
  input: { name: string; presentation: Presentation; options: unknown },
): Promise<{ status: "created"; view: MyView } | Refused> {
  // Judged in this order: access, name, options. The options need transactions of their own.
  const reached = await withActingAccount(actor, (client) =>
    reaches(client, workspaceId),
  );
  if (!reached) return { status: "not_found" };
  const name = normalizeViewName(input.name);
  if (name === null) return { status: "invalid_name" };
  const checked = await checkOptions(actor, workspaceId, input.options);
  if (checked.status !== "ok") return checked;
  return withActingAccount(actor, async (client) => {
    if (!(await reaches(client, workspaceId))) {
      return { status: "not_found" as const };
    }
    await keepGiven(client, actor, workspaceId);
    const id = randomUUID();
    await insertView(client, actor, workspaceId, {
      id,
      kind: "my_tasks",
      name,
      presentation: input.presentation,
      options: checked.options,
    });
    const view = (await findView(client, actor, workspaceId, id))!;
    return { status: "created" as const, view };
  });
}

/** Renames a view, changes what it shows or moves it directly behind another one (null: front). */
export async function changeMyView(
  actor: Actor,
  workspaceId: string,
  viewId: string,
  change: {
    version: number;
    name?: string;
    presentation?: Presentation;
    options?: unknown;
    after?: string | null;
  },
): Promise<
  | { status: "changed"; view: MyView }
  | { status: "invalid_after" }
  | Refused
  | VersionConflict
> {
  // Judged before the input, so that a hidden view answers like a missing one.
  const known = await withActingAccount(actor, (client) =>
    findView(client, actor, workspaceId, viewId),
  );
  if (!known) return { status: "not_found" };
  const name =
    change.name === undefined ? undefined : normalizeViewName(change.name);
  if (name === null) return { status: "invalid_name" };
  const checked =
    change.options === undefined
      ? undefined
      : await checkOptions(actor, workspaceId, change.options);
  if (checked && checked.status !== "ok") return checked;
  return withActingAccount(actor, async (client) => {
    const before = await toChange(client, actor, workspaceId, viewId);
    if (!before) return { status: "not_found" as const };
    const conflict = await lockVersion(
      client,
      "workspace_view",
      before.id,
      change.version,
    );
    if (conflict) return conflict;
    let position: string | null = before.position;
    if (change.after !== undefined) {
      position = await positionBehind(
        client,
        {
          table: "workspace_view",
          ownerColumn: "workspace_id",
          ownerId: workspaceId,
          condition: "created_by = app.acting_account() AND kind = 'my_tasks'",
        },
        before.id,
        change.after?.toLowerCase() ?? null,
      );
      if (position === null) return { status: "invalid_after" as const };
    }
    await client.query(
      `UPDATE workspace_view SET name = $2, presentation = $3, options = $4::jsonb,
              position = $5::numeric
        WHERE id = $1`,
      [
        before.id,
        name ?? before.name,
        change.presentation ?? before.presentation,
        JSON.stringify(checked ? checked.options : before.options),
        position,
      ],
    );
    const view = (await findView(client, actor, workspaceId, before.id))!;
    return { status: "changed" as const, view };
  });
}

/** Removing the last one brings the given views back. */
export function removeMyView(
  actor: Actor,
  workspaceId: string,
  viewId: string,
  version: number,
): Promise<{ status: "removed" | "not_found" } | VersionConflict> {
  return withActingAccount(actor, async (client) => {
    const row = await toChange(client, actor, workspaceId, viewId);
    if (!row) return { status: "not_found" as const };
    const conflict = await lockVersion(
      client,
      "workspace_view",
      row.id,
      version,
    );
    if (conflict) return conflict;
    await client.query("DELETE FROM workspace_view WHERE id = $1", [row.id]);
    return { status: "removed" as const };
  });
}
