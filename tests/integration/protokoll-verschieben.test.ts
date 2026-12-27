import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { listAuditContents, listAuditLines } from "@/lib/audit";
import { createBoard } from "@/lib/boards/write";
import { moveBoard } from "@/lib/boards/move";
import { createFileFolder } from "@/lib/files/folders";
import { moveFiles } from "@/lib/files/move";
import { movePage, movePageToPlace } from "@/lib/pages/move";
import { createPage } from "@/lib/pages/write";
import { createTask } from "@/lib/tasks";
import {
  addTaskToProject,
  moveTaskToProject,
  removeTaskFromProject,
} from "@/lib/tasks/projects";
import { createStorageKey } from "@/lib/storage";
import {
  actor,
  admin,
  ids,
  role,
  setUp,
  sql,
  tearDown,
  ws,
} from "./persoenlicher-bereich-daten";
import { loggedBy, type Logged } from "./protokoll-daten";

// What the audit log hears of moving, and what a reader learns of both places.

vi.mock("@/lib/db", async () => import("./psql-db"));

// The admin of the workspace sees "from" and "to" one at a time, never "none".
const places = {
  from: randomUUID(),
  to: randomUUID(),
  none: randomUUID(),
  project: randomUUID(),
  other: randomUUID(),
};
const personal = { area: "", project: randomUUID() };
let type = "";

beforeAll(() => {
  setUp();
  admin(`INSERT INTO app.teamspace (id, workspace_id, name) VALUES
  ('${places.from}', '${ws.own}', 'Herkunft'), ('${places.to}', '${ws.own}', 'Ziel'), ('${places.none}', '${ws.own}', 'Abseits');
INSERT INTO app.project (id, workspace_id, name) VALUES
  ('${places.project}', '${ws.own}', 'Zweites'), ('${places.other}', '${ws.own}', 'Drittes');
INSERT INTO app.place_member (place_id, workspace_id, kind, user_id, role_id)
  SELECT p.id, p.workspace_id, p.kind, '${ids.member}', ${role("project_manager")}
    FROM app.place p WHERE p.workspace_id = '${ws.own}' AND p.kind <> 'personal'
  ON CONFLICT (place_id, user_id) DO UPDATE SET role_id = EXCLUDED.role_id;
INSERT INTO app.auth_two_factor (secret, backup_codes, user_id, verified) VALUES
  ('s', 'b', '${ids.owner}', true), ('s', 'b', '${ids.admin}', true), ('s', 'b', '${ids.member}', true);
UPDATE app.auth_user SET two_factor_enabled = true WHERE id IN ('${ids.owner}', '${ids.admin}', '${ids.member}');
BEGIN;
SELECT set_config('buketz.acting_account', '${ids.member}', true);
SELECT app.open_personal('${ws.own}');
SELECT app.create_own_project('${ws.own}', '${personal.project}', 'Eigenes');
COMMIT;`);
  personal.area = sql(
    `SELECT id FROM app.personal WHERE workspace_id = '${ws.own}'`,
  );
  type = sql(
    `SELECT id FROM app.page_type WHERE workspace_id = '${ws.own}' AND active ORDER BY position LIMIT 1`,
  );
});
afterAll(tearDown);

const member = () => actor("member");
const teamspace = (id: string) => ({ kind: "teamspace" as const, id });
const area = () => ({ kind: "personal" as const, id: personal.area });
const told = (fn: () => unknown) => loggedBy(ws.own, fn);
const done = <T extends { status: string }>(result: T, status: string) => {
  expect(result.status).toBe(status);
  return result as Extract<T, { status: string }>;
};

async function page(title: string, place: string, parentId?: string) {
  const result = await createPage(member(), teamspace(place), {
    title,
    type,
    parentId,
  });
  expect(result.status).toBe("created");
  return (result as { page: { id: string; version: number } }).page;
}
const versionOf = (table: string, id: string) =>
  Number(sql(`SELECT version FROM app.${table} WHERE id = '${id}'`));

/** The contents of a line as the account reads them. */
async function contents(who: "owner" | "admin", logged: Logged[]) {
  const found = await listAuditContents(actor(who), ws.own, logged[0]!.line, {
    limit: 100,
    after: null,
  });
  if (found.status !== "ok") throw new Error(found.status);
  return found.items;
}
const lineOf = async (who: "owner" | "admin", id: string, placeId?: string) => {
  const found = await listAuditLines(actor(who), ws.own, {
    limit: 100,
    after: null,
    placeIds: placeId ? [placeId] : undefined,
  });
  if (found.status !== "ok") throw new Error(found.status);
  return found.items.find((line) => line.id === id);
};
const sides = (content: { from: unknown; to: unknown }) =>
  [content.from, content.to].map((side) =>
    (side as { state: string; name: string | null }[]).map(
      (place) => place.name ?? place.state,
    ),
  );

describe("a tree of pages", () => {
  it("is told with both places when it changes its place, and not for its order", async () => {
    admin(`INSERT INTO app.place_member (place_id, workspace_id, kind, user_id, role_id)
  VALUES ('${places.from}', '${ws.own}', 'teamspace', '${ids.admin}', ${role("project_viewer")});`);
    const parent = await page("Oben", places.from);
    const child = await page("Unten", places.from, parent.id);
    const sibling = await page("Daneben", places.from);
    expect(await told(() => page("Neu", places.from))).toEqual([]);
    expect(
      await told(async () =>
        done(
          await movePage(member(), sibling.id, {
            version: versionOf("page", sibling.id),
            parentId: null,
            after: null,
          }),
          "moved",
        ),
      ),
    ).toEqual([]);

    const below = await told(async () =>
      done(
        await movePage(member(), sibling.id, {
          version: versionOf("page", sibling.id),
          parentId: parent.id,
        }),
        "moved",
      ),
    );
    expect(below).toHaveLength(1);
    const reordered = (await contents("admin", below)).at(-1);
    expect(sides(reordered!)).toEqual([["Herkunft"], ["Herkunft"]]);
    expect(reordered!.before).toEqual({ parent: null });
    expect(reordered!.after).toEqual({
      parent: { id: parent.id, title: "Oben" },
    });

    const moved = await told(async () =>
      done(
        await movePageToPlace(
          member(),
          parent.id,
          teamspace(places.to),
          versionOf("page", parent.id),
        ),
        "moved",
      ),
    );
    expect(moved.map((it) => it.title).sort()).toEqual([
      "Daneben",
      "Oben",
      "Unten",
    ]);
    expect(new Set(moved.map((it) => it.line)).size).toBe(1);
    expect(moved.every((it) => it.place === places.from)).toBe(true);
    expect(moved.map((it) => it.id)).toContain(child.id);

    const seen = await contents("admin", moved);
    expect(sides(seen.at(-1)!)).toEqual([["Herkunft"], ["hidden"]]);
    expect(seen.at(-1)!.title).not.toBeNull();
    // The destination is found by those who see it, not by the others.
    expect(await lineOf("admin", moved[0]!.line, places.to)).toBeUndefined();
    expect(await lineOf("owner", moved[0]!.line, places.to)).toBeDefined();
  });

  it("shows a reader only the side that it sees, and neither title nor side else", async () => {
    const target = await page("Ankunft", places.none);
    const onlyTo = await told(async () =>
      done(
        await movePageToPlace(member(), target.id, teamspace(places.from), 1),
        "moved",
      ),
    );
    const arrived = (await contents("admin", onlyTo)).at(-1);
    expect(sides(arrived!)).toEqual([["hidden"], ["Herkunft"]]);
    expect(arrived!.title).toBe("Ankunft");
    expect((await lineOf("admin", onlyTo[0]!.line))!.place!.state).toBe(
      "hidden",
    );

    const elsewhere = await page("Verborgen", places.to);
    const neither = await told(async () =>
      done(
        await movePageToPlace(
          member(),
          elsewhere.id,
          teamspace(places.none),
          1,
        ),
        "moved",
      ),
    );
    const hidden = (await contents("admin", neither)).at(-1);
    expect(hidden).toMatchObject({ hidden: true, title: null, id: null });
    expect(sides(hidden!)).toEqual([["hidden"], ["hidden"]]);
  });

  it("says nothing of a personal area but that there is no permission", async () => {
    const leaving = await page("Geht", places.from);
    const logged = await told(async () =>
      done(await movePageToPlace(member(), leaving.id, area(), 1), "moved"),
    );
    expect(logged).toEqual([
      expect.objectContaining({
        ...{ title: "Geht", place: places.from, others: null },
      }),
    ]);
    const content = (await contents("owner", logged)).at(-1);
    expect(sides(content!)).toEqual([["Herkunft"], ["hidden"]]);
    expect(JSON.stringify(content)).not.toContain(personal.area);

    expect(
      await told(async () =>
        done(
          await movePageToPlace(
            member(),
            leaving.id,
            teamspace(places.from),
            versionOf("page", leaving.id),
          ),
          "moved",
        ),
      ),
    ).toEqual([]);
  });
});

describe("boards, files and folders", () => {
  it("are told with what goes along, and folders inside a place", async () => {
    const board = await createBoard(member(), teamspace(places.from), {
      name: "Tafel",
    });
    if (board.status !== "created") throw new Error(board.status);
    expect(
      (
        await told(async () =>
          done(
            await moveBoard(member(), board.board.id, teamspace(places.to), 1),
            "moved",
          ),
        )
      ).map((it) => [it.action, it.kind, it.title]),
    ).toEqual([["moved", "board", "Tafel"]]);

    const folder = async (name: string, parentId?: string) => {
      const result = await createFileFolder(member(), teamspace(places.from), {
        name,
        parentId,
      });
      if (result.status !== "created") throw new Error(result.status);
      return result.folder.id;
    };
    const outer = await folder("Außen");
    const inner = await folder("Innen");
    const file = randomUUID();
    admin(`BEGIN;
INSERT INTO app.file (id, workspace_id, teamspace_id, name, folder_id) VALUES ('${file}', '${ws.own}', '${places.from}', 'Blatt.txt', '${inner}');
INSERT INTO app.file_version (file_id, workspace_id, number, name, content_type, size, sha256, storage_key)
  VALUES ('${file}', '${ws.own}', 1, 'Blatt.txt', 'text/plain', 0, repeat('0', 64), '${createStorageKey()}');
COMMIT;`);
    const move = (
      folders: string[],
      files: string[],
      place: string,
      folderId: string | null,
    ) =>
      told(async () =>
        done(
          await moveFiles(member(), {
            folders,
            files,
            target: { ...teamspace(place), folderId },
          }),
          "moved",
        ),
      );
    const within = await move([inner], [], places.from, outer);
    expect(within.map((it) => it.title)).toEqual(["Innen"]);
    const content = (await contents("owner", within)).at(-1);
    expect(content!.after).toEqual({
      folder: { id: outer, title: "Außen" },
    });

    const across = await move([outer], [], places.to, null);
    expect(across.map((it) => it.title).sort()).toEqual([
      "Außen",
      "Blatt.txt",
      "Innen",
    ]);
    expect(new Set(across.map((it) => it.line)).size).toBe(1);
  });
});

describe("tasks", () => {
  const task = async (title: string) => {
    const result = await createTask(member(), places.project, { title });
    if (result.status !== "created") throw new Error(result.status);
    return result.task.id;
  };
  const version = async (id: string) => versionOf("task", id);

  it("is told for adding, removing and moving, and not for its creation", async () => {
    let id = "";
    expect(await told(async () => (id = await task("Wandert")))).toEqual([]);
    const sidesOf = async (fn: () => Promise<{ status: string }>) => {
      const logged = await told(fn);
      expect(logged).toHaveLength(1);
      return sides((await contents("owner", logged)).at(-1)!);
    };
    expect(
      await sidesOf(async () =>
        addTaskToProject(member(), id, places.other, await version(id)),
      ),
    ).toEqual([[], ["Drittes"]]);
    expect(
      await sidesOf(async () =>
        removeTaskFromProject(member(), id, places.other, await version(id)),
      ),
    ).toEqual([["Drittes"], []]);
    expect(
      await sidesOf(async () =>
        moveTaskToProject(member(), id, {
          from: places.project,
          to: places.other,
          version: await version(id),
        }),
      ),
    ).toEqual([["Zweites"], ["Drittes"]]);
  });

  it("names no project of a personal area in either direction", async () => {
    const id = await task("Privat werden");
    expect(
      await told(async () =>
        done(
          await addTaskToProject(
            member(),
            id,
            personal.project,
            await version(id),
          ),
          "ok",
        ),
      ),
    ).toEqual([]);
    const left = await told(async () =>
      done(
        await removeTaskFromProject(
          member(),
          id,
          places.project,
          await version(id),
        ),
        "removed",
      ),
    );
    expect(left).toEqual([
      expect.objectContaining({ place: places.project, others: null }),
    ]);
    const content = (await contents("owner", left)).at(-1);
    expect(sides(content!)).toEqual([["Zweites"], ["hidden"]]);
    expect(JSON.stringify(content)).not.toContain(personal.project);
    expect(
      await told(async () =>
        done(
          await addTaskToProject(
            member(),
            id,
            places.project,
            await version(id),
          ),
          "ok",
        ),
      ),
    ).toEqual([]);
  });
});

describe("reading", () => {
  it("is refused without the permission and to other workspaces", async () => {
    for (const who of ["member", "outsider", "guest"] as const) {
      const found = await listAuditLines(actor(who), ws.own, {
        limit: 1,
        after: null,
      });
      expect(found.status).not.toBe("ok");
    }
  });
});
