import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  admin,
  call,
  get,
  ids,
  ok,
  pathOf,
  place,
  post,
  remove,
  restore,
  setUp,
  sql,
  tearDown,
  ws,
  type Kind,
  type Who,
} from "./ort-loeschen-daten";
import { lines, loggedBy, type Logged } from "./protokoll-daten";
import { filesScanned, psql, waitFor } from "./stack";

// What the audit log keeps of tasks, comments, pages, boards, files, folders and places, on every way that deletes or
// restores them. Bases are in protokoll-bases.test.ts, how it groups in protokoll-vorgang.test.ts.

type Item = Record<string, unknown> & { id: string; version: number };

const at = {} as Record<"project" | "second" | "teamspace", string>;
beforeAll(async () => {
  await setUp();
  at.project = await place("project", "Kampagne", "member");
  at.second = await place("project", "Zweites", "member");
  at.teamspace = await place("teamspace", "Handbuch", "member");
});
afterAll(tearDown);

const told = (fn: () => unknown) => loggedBy(ws.own, fn);
const discard = async (path: string, who: Who = "manager") =>
  ok(
    await call("DELETE", path, who, undefined, {
      "If-Match": String((await get(path, who)).version),
    }),
  );
const newTask = (title: string, project = at.project) =>
  post<Item>(`/projects/${project}/tasks`, { title });
const newPage = (title: string, more: object = {}) =>
  post<Item>(`/teamspaces/${at.teamspace}/pages`, {
    title,
    type: sql(
      `SELECT id FROM app.page_type WHERE workspace_id = '${ws.own}' ORDER BY position, id LIMIT 1`,
    ),
    ...more,
  });
const newBoard = (name: string) =>
  post<Item>(`/projects/${at.project}/boards`, { name });
const newFile = async (name: string, project = at.project) => {
  const file = await post<Item>(
    `/projects/${project}/files?name=${name}`,
    "Inhalt",
  );
  await filesScanned(ws.own);
  return file;
};
const versionOf = (table: string, id: string) =>
  Number(sql(`SELECT version FROM app.${table} WHERE id = '${id}'`));
const bringBack = async (
  kind: "task" | "page" | "board",
  id: string,
  target: object = {},
  who: Who = "manager",
) =>
  ok(
    await call("POST", `/${kind}s/${id}/restore`, who, {
      version: versionOf(kind, id),
      ...target,
    }),
  );

/** What a person does, for what differs. */
const by = (who: Who, more: Partial<Logged>): Partial<Logged> => {
  const isAgent = who.endsWith("Agent");
  return {
    action: "deleted",
    actor: isAgent ? "token" : "person",
    account: ids[who.replace("Agent", "") as "manager"],
    channel: isAgent ? "api" : "app",
    reason: null,
    final: false,
    others: null,
    number: null,
    ...more,
  };
};
/** What the worker does. */
const worker = (more: Partial<Logged>): Partial<Logged> => ({
  action: "deleted",
  actor: "system",
  account: null,
  channel: "app",
  reason: "trash_expired",
  final: true,
  ...more,
});

/** Lets the worker delete the objects for good. */
async function purge(table: "task" | "page" | "board" | "file", id: string) {
  sql(
    `UPDATE app.${table} SET deleted_at = now() - interval '9999 days' WHERE id = '${id}'`,
  );
  psql("buketz_app", `INSERT INTO job (type) VALUES ('${table}s.purge')`);
  const left = await waitFor(
    async () => sql(`SELECT count(*) FROM app.${table} WHERE id = '${id}'`),
    (count) => count === "0",
    60_000,
    200,
  );
  expect(left).toBe("0");
}

describe.each(["manager", "managerAgent"] as const)("by %s", (who) => {
  it("a task, back where it was and elsewhere", async () => {
    const task = await newTask("Flyer");
    const its = { kind: "task", id: task.id, title: "Flyer" };
    expect(await told(() => discard(`/tasks/${task.id}`, who))).toEqual([
      expect.objectContaining(by(who, { ...its, place: at.project })),
    ]);
    expect(await told(() => bringBack("task", task.id, {}, who))).toEqual([
      expect.objectContaining(
        by(who, { ...its, action: "restored", place: at.project }),
      ),
    ]);
    await discard(`/tasks/${task.id}`, who);
    expect(
      await told(() =>
        bringBack("task", task.id, { projectId: at.second }, who),
      ),
    ).toEqual([
      expect.objectContaining(
        by(who, { ...its, action: "restored", place: at.second }),
      ),
    ]);
  });

  it("a page, back where it was and elsewhere", async () => {
    const page = await newPage("Regeln");
    const its = { kind: "page", id: page.id, title: "Regeln" };
    expect(await told(() => discard(`/pages/${page.id}`, who))).toEqual([
      expect.objectContaining(by(who, { ...its, place: at.teamspace })),
    ]);
    expect(await told(() => bringBack("page", page.id, {}, who))).toEqual([
      expect.objectContaining(
        by(who, { ...its, action: "restored", place: at.teamspace }),
      ),
    ]);
    await discard(`/pages/${page.id}`, who);
    expect(
      await told(() =>
        bringBack("page", page.id, { projectId: at.project }, who),
      ),
    ).toEqual([
      expect.objectContaining(
        by(who, { ...its, action: "restored", place: at.project }),
      ),
    ]);
  });

  it("a board, back where it was and elsewhere", async () => {
    const board = await newBoard("Skizze");
    const its = { kind: "board", id: board.id, title: "Skizze" };
    expect(await told(() => discard(`/boards/${board.id}`, who))).toEqual([
      expect.objectContaining(by(who, { ...its, place: at.project })),
    ]);
    expect(await told(() => bringBack("board", board.id, {}, who))).toEqual([
      expect.objectContaining(
        by(who, { ...its, action: "restored", place: at.project }),
      ),
    ]);
    await discard(`/boards/${board.id}`, who);
    expect(
      await told(() =>
        bringBack("board", board.id, { teamspaceId: at.teamspace }, who),
      ),
    ).toEqual([
      expect.objectContaining(
        by(who, { ...its, action: "restored", place: at.teamspace }),
      ),
    ]);
  });

  it("files, back where they were and elsewhere", async () => {
    const names = [`${who}-a.txt`, `${who}-b.txt`];
    const files = [await newFile(names[0]!), await newFile(names[1]!)];
    const all = (more: Partial<Logged>) =>
      expect.arrayContaining(
        files.map(({ id }, n) =>
          expect.objectContaining(
            by(who, {
              kind: "file",
              id,
              title: names[n],
              ...more,
            }),
          ),
        ),
      );
    const send = async (what: "delete" | "restore", target: object = {}) =>
      ok(
        await call("POST", `/files/${what}`, who, {
          files: files.map(({ id }) => id),
          ...target,
        }),
      );
    const gone = await told(() => send("delete"));
    expect(gone).toHaveLength(2);
    expect(gone).toEqual(all({ place: at.project }));
    const back = await told(() => send("restore"));
    expect(back).toHaveLength(2);
    expect(back).toEqual(all({ action: "restored", place: at.project }));
    await send("delete");
    const elsewhere = await told(() =>
      send("restore", { teamspaceId: at.teamspace }),
    );
    expect(elsewhere).toHaveLength(2);
    expect(elsewhere).toEqual(all({ action: "restored", place: at.teamspace }));
  });

  it("a comment by its task, without its text", async () => {
    const task = await newTask("Besprochen");
    const comment = await post<Item>(`/tasks/${task.id}/comments`, {
      body: "Vertraulich",
    });
    const logged = await told(() => discard(`/comments/${comment.id}`, who));
    expect(logged).toEqual([
      expect.objectContaining(
        by(who, {
          ...{ kind: "comment", id: comment.id, title: "Besprochen" },
          ...{ place: at.project, final: true },
        }),
      ),
    ]);
    expect(JSON.stringify(logged)).not.toContain("Vertraulich");
  });

  it("a folder, which has no trash, and an earlier version of a file", async () => {
    const folder = await post<Item>(`/projects/${at.project}/file-folders`, {
      name: `Ordner ${who}`,
    });
    expect(
      await told(async () =>
        ok(await call("DELETE", `/file-folders/${folder.id}`, who)),
      ),
    ).toEqual([
      expect.objectContaining(
        by(who, {
          ...{ kind: "folder", id: folder.id, title: `Ordner ${who}` },
          ...{ place: at.project, final: true },
        }),
      ),
    ]);

    const name = `${who}-plan.txt`;
    const file = await newFile(name);
    await ok(
      await call("POST", `/files/${file.id}/versions`, "manager", "Zwei", {
        "If-Match": String(file.version),
      }),
      201,
    );
    await filesScanned(ws.own);
    expect(
      await told(async () =>
        ok(
          await call("POST", "/files/cleanup/delete-versions", who, {
            files: [{ id: file.id, version: 2 }],
          }),
        ),
      ),
    ).toEqual([
      expect.objectContaining(
        by(who, {
          ...{ kind: "file_version", id: file.id, title: name },
          ...{ number: 1, place: at.project, final: true },
        }),
      ),
    ]);
  });
});

describe("what belongs together", () => {
  it("is told one by one, tasks below another and pages below another", async () => {
    const [top, below] = [await newTask("Oben"), await newTask("Unten")];
    await ok(
      await call("PUT", `/tasks/${below.id}/parent`, "manager", {
        version: below.version,
        parent: top.id,
      }),
    );
    const tasks = await told(() => discard(`/tasks/${top.id}`));
    expect(tasks.map(({ title }) => title).sort()).toEqual(["Oben", "Unten"]);
    expect(lines(tasks).size).toBe(1);

    const page = await newPage("Kapitel");
    await newPage("Abschnitt", { parentId: page.id });
    const pages = await told(() => discard(`/pages/${page.id}`));
    expect(pages.map(({ title }) => title).sort()).toEqual([
      "Abschnitt",
      "Kapitel",
    ]);
  });

  it("is one task in several projects, with all of them", async () => {
    const task = await newTask("Geteilt");
    await ok(
      await call("PUT", `/tasks/${task.id}/projects/${at.second}`, "manager", {
        version: task.version,
      }),
    );
    const [logged, ...more] = await told(() => discard(`/tasks/${task.id}`));
    expect(more).toEqual([]);
    expect([logged!.place, ...logged!.others!].sort()).toEqual(
      [at.project, at.second].sort(),
    );
  });

  it("is told of a batch, of which nothing stays when it fails", async () => {
    const folder = (name: string) =>
      post<Item>(`/projects/${at.project}/file-folders`, { name });
    const folders = [await folder("Stapel 1"), await folder("Stapel 2")];
    const send = async (...ids: string[]) =>
      ok(
        await call("POST", "/batch", "managerAgent", {
          operations: [
            {
              atomic: true,
              operations: ids.map((id) => ({
                method: "DELETE",
                path: `/api/v1/file-folders/${id}`,
              })),
            },
          ],
        }),
      );
    expect(await told(() => send(folders[0]!.id, randomUUID()))).toEqual([]);
    expect(
      sql(
        `SELECT count(*) FROM app.file_folder WHERE id = '${folders[0]!.id}'`,
      ),
    ).toBe("1");
    const logged = await told(() => send(...folders.map(({ id }) => id)));
    expect(logged).toEqual(
      ["Stapel 1", "Stapel 2"].map((title) =>
        expect.objectContaining(
          by("managerAgent", { kind: "folder", title, final: true }),
        ),
      ),
    );
    expect(lines(logged).size).toBe(1);
  });
});

describe("the worker", () => {
  it("deletes for good as nobody, with the reason", async () => {
    const task = await newTask("Alt");
    const page = await newPage("Alt");
    const board = await newBoard("Alt");
    const file = await newFile("alt.txt");
    await discard(`/tasks/${task.id}`);
    await discard(`/pages/${page.id}`);
    await discard(`/boards/${board.id}`);
    await ok(
      await call("POST", "/files/delete", "manager", { files: [file.id] }),
    );
    for (const [kind, { id }, place] of [
      ["task", task, at.project],
      ["page", page, at.teamspace],
      ["board", board, at.project],
      ["file", file, at.project],
    ] as const) {
      // Of a file also its versions go, which are not told.
      const logged = await told(() => purge(kind, id));
      expect(logged, kind).toEqual([
        expect.objectContaining(worker({ kind, id, place })),
      ]);
    }
  });
});

describe("a place", () => {
  const purged = async (kind: Kind, id: string) => {
    sql(
      `UPDATE app.trashed_place SET deleted_at = now() - interval '9999 days' WHERE place_id = '${id}'`,
    );
    psql("buketz_app", "INSERT INTO job (type) VALUES ('places.purge')");
    const left = await waitFor(
      async () => sql(`SELECT count(*) FROM app.${kind} WHERE id = '${id}'`),
      (count) => count === "0",
      60_000,
      200,
    );
    expect(left).toBe("0");
  };

  it("is told alone with how much is in it, also when it ends", async () => {
    const id = await place("project", "Messe");
    const path = pathOf("project", id);
    const own = await newTask("Nur hier", id);
    const kept = await newTask("Auch dort", id);
    await ok(
      await call("PUT", `/tasks/${kept.id}/projects/${at.second}`, "manager", {
        version: kept.version,
      }),
    );
    await post(`${path}/boards`, { name: "Stand" });
    await newFile("messe.txt", id);
    const before = await newTask("Vorher gelöscht", id);
    await discard(`/tasks/${before.id}`);

    const its = { kind: "project", id, title: "Messe", place: id };
    expect(await told(async () => ok(await remove("project", id)))).toEqual([
      expect.objectContaining(by("manager", { ...its, contents: 4 })),
    ]);
    expect(await told(async () => ok(await restore("project", id)))).toEqual([
      expect.objectContaining(
        by("manager", { ...its, action: "restored", contents: 4 }),
      ),
    ]);
    await ok(await remove("project", id));
    // What ends with it: not the task that another project keeps, but the one that was deleted before.
    expect(await told(() => purged("project", id))).toEqual([
      expect.objectContaining(worker({ ...its, contents: 4 })),
    ]);
    expect(sql(`SELECT count(*) FROM app.task WHERE id = '${own.id}'`)).toBe(
      "0",
    );
    expect(sql(`SELECT count(*) FROM app.task WHERE id = '${kept.id}'`)).toBe(
      "1",
    );
  });

  it.each(["teamspace", "base"] as const)(
    "a %s, there and back and gone",
    async (kind) => {
      const id = await place(kind, `Ein ${kind}`);
      const its = { kind, id, title: `Ein ${kind}`, place: id, contents: 0 };
      expect(await told(async () => ok(await remove(kind, id)))).toEqual([
        expect.objectContaining(by("manager", its)),
      ]);
      expect(await told(async () => ok(await restore(kind, id)))).toEqual([
        expect.objectContaining(by("manager", { ...its, action: "restored" })),
      ]);
      await ok(await remove(kind, id));
      expect(await told(() => purged(kind, id))).toEqual([
        expect.objectContaining(worker(its)),
      ]);
    },
  );

  it("of a workspace that is deleted for good leaves no log", () => {
    const id = randomUUID();
    admin(`INSERT INTO app.workspace (id, name) VALUES ('${id}', 'Endet');
INSERT INTO app.project (id, workspace_id, name) VALUES ('${id}', '${id}', 'Endet mit');
INSERT INTO app.trashed_place (place_id, workspace_id, kind) VALUES ('${id}', '${id}', 'project');
INSERT INTO app.deleted_workspace (workspace_id, deleted_at) VALUES ('${id}', now() - interval '30 days 1 minute');`);
    const count = () =>
      sql(
        `SELECT (SELECT count(*) FROM app.audit_entry WHERE workspace_id = '${id}') || ' ' ||
                (SELECT count(*) FROM app.audit_item WHERE workspace_id = '${id}')`,
      );
    expect(count()).toBe("1 1");
    const step = () => sql(`SELECT app.purge_workspace('${id}', 100)`);
    for (let n = 0; n < 300 && step() === "t"; n++) {
      expect(Number(count().split(" ")[0])).toBeLessThanOrEqual(1);
    }
    expect(count()).toBe("0 0");
    expect(sql(`SELECT count(*) FROM app.workspace WHERE id = '${id}'`)).toBe(
      "0",
    );
    // The proof of the deletion belongs to no workspace.
    sql(`DELETE FROM app.account_event WHERE workspace_id = '${id}'`);
  });
});
