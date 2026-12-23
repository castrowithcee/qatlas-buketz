import { createHash, randomUUID } from "node:crypto";
import type { PoolClient } from "pg";
import type { Actor } from "@/lib/auth/actor";
import { withActingAccount } from "@/lib/db";
import { positionBehind } from "@/lib/db/position";
import { lockVersion, type VersionConflict } from "@/lib/db/version";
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
    version: 1,
  }));

async function stored(
  client: PoolClient,
  actor: Actor,
  workspaceId: string,
): Promise<MyView[]> {
  const result = await client.query<MyView>(
    `${selectViewsSql("my_tasks")} ORDER BY workspace_view.position, id`,
    [workspaceId, actor.accountId],
  );
  return result.rows.map(({ id, name, presentation, options, version }) => ({
    id,
    name,
    presentation,
    options,
    version,
  }));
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
  if (givenViews(actor, workspaceId).some((view) => view.id === id)) {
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
    const views = await stored(client, actor, workspaceId);
    return views.length > 0 ? views : givenViews(actor, workspaceId);
  });
}

type Refused = { status: "invalid_name" | "invalid_options" | "not_found" };

export function createMyView(
  actor: Actor,
  workspaceId: string,
  input: { name: string; presentation: Presentation; options: unknown },
): Promise<
  { status: "created"; view: { id: string; name: string } } | Refused
> {
  return withActingAccount(actor, async (client) => {
    if (!(await reaches(client, workspaceId))) {
      return { status: "not_found" as const };
    }
    const name = normalizeViewName(input.name);
    if (name === null) return { status: "invalid_name" as const };
    const parsed = myViewOptionsSchema.safeParse(input.options);
    if (!parsed.success) return { status: "invalid_options" as const };
    await keepGiven(client, actor, workspaceId);
    const id = randomUUID();
    await insertView(client, actor, workspaceId, {
      id,
      kind: "my_tasks",
      name,
      presentation: input.presentation,
      options: parsed.data,
    });
    return { status: "created" as const, view: { id, name } };
  });
}

/** Renames a view, changes what it shows or moves it directly behind another one (null: front). */
export function changeMyView(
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
  | { status: "changed"; name: string }
  | { status: "invalid_after" }
  | Refused
  | VersionConflict
> {
  return withActingAccount(actor, async (client) => {
    const name =
      change.name === undefined ? undefined : normalizeViewName(change.name);
    if (name === null) return { status: "invalid_name" as const };
    const parsed =
      change.options === undefined
        ? undefined
        : myViewOptionsSchema.safeParse(change.options);
    if (parsed && !parsed.success) {
      return { status: "invalid_options" as const };
    }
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
        JSON.stringify(parsed ? parsed.data : before.options),
        position,
      ],
    );
    return { status: "changed" as const, name: name ?? before.name };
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
