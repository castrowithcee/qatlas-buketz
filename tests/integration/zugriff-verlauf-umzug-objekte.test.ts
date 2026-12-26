import { randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApiTokenValue } from "@/lib/tokens/token";
import { baseUrl, filesScanned, psql, psqlSession } from "./stack";

// What zugriff-verlauf-umzug.test.ts says of pages, for boards, files and folders: their history stays with
// who may see it where they were, whoever moves them and wherever they go.
const run = randomBytes(4).toString("hex");
const names = [
  "keeper", // manages the projects, edits in the first teamspace
  "mover", // edits the projects without their history, manages both teamspaces
  "reader", // edits in the first teamspace alone
  "member", // of the workspace, in no place
  "outsider", // manages a project of another workspace
  "stranger", // account without any workspace
] as const;
type Name = (typeof names)[number];
const byName = <T>(make: (n: Name) => T) =>
  Object.fromEntries(names.map((n) => [n, make(n)])) as Record<Name, T>;
const ids = byName(() => randomUUID());
const tokens = byName(() => createApiTokenValue());
const ws = { own: randomUUID(), other: randomUUID() };
const project = randomUUID();
const shared = randomUUID(); // another project of the same people, whose history they all see
const gone = randomUUID(); // a project like the first one, deleted for good in a test
const foreign = randomUUID();
const first = randomUUID();
const second = randomUUID();
const personal = randomUUID();
const type = randomUUID();
const userList = names.map((n) => `'${ids[n]}'`).join(",");
const admin = (text: string) => {
  const out = psqlSession("postgres", text);
  expect(out, text).not.toMatch(/ERROR|FATAL/);
  return out;
};
const sql = (text: string) => psql("postgres", text);

type Doc = { id: string; version: number; [key: string]: unknown };
type Target = { [key in `${"project" | "teamspace" | "personal"}Id`]?: string };
const toFirst = { teamspaceId: first };
const toSecond = { teamspaceId: second };
const toPersonal = { personalId: personal };
const home = { projectId: project };

const send = (
  method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE",
  path: string,
  who: Name,
  body?: object | string,
  headers: Record<string, string> = {},
) =>
  fetch(new URL(`/api/v1/${path}`, baseUrl), {
    method,
    headers: {
      Authorization: `Bearer ${tokens[who].token}`,
      ...(typeof body === "object"
        ? { "Content-Type": "application/json" }
        : {}),
      ...(method === "GET" ? {} : { "Idempotency-Key": randomUUID() }),
      ...headers,
    },
    body: typeof body === "object" ? JSON.stringify(body) : body,
  });
const get = (path: string, who: Name) => send("GET", path, who);
async function ok<T = Doc>(
  answer: Promise<Response>,
  status = 200,
): Promise<T> {
  const response = await answer;
  const body = await response.json();
  expect(response.status, JSON.stringify(body)).toBe(status);
  return body;
}
async function refusal(answer: Promise<Response>, status: number) {
  const response = await answer;
  expect(response.status, await response.text()).toBe(status);
}
const others = ["member", "outsider", "stranger"] as const;

const nobody = {
  ...{ createdBy: null, createdByToken: null, createdAt: null },
  ...{ updatedBy: null, updatedByToken: null, updatedAt: null },
};

/** A board of the keeper with an element, images of these files and a named version. */
async function board(name: string, place = project, images: string[] = []) {
  const { id } = await ok(
    send("POST", `projects/${place}/boards`, "keeper", { name }),
    201,
  );
  await ok(
    send("POST", `boards/${id}/elements`, "keeper", {
      add: [
        { type: "text", text: "alt" },
        ...images.map((file) => ({ type: "image", file })),
      ],
    }),
  );
  await saveVersion(id, "alte Fassung", "keeper");
  return id;
}
const saveVersion = (id: string, name: string, who: Name) =>
  ok<{ number: number }>(
    send("POST", `boards/${id}/versions`, who, { name }),
    201,
  );
const boardOf = (id: string, who: Name) => ok(get(`boards/${id}`, who));
const moveBoard = async (id: string, target: Target, who: Name = "mover") =>
  ok(
    send("PUT", `boards/${id}/place`, who, {
      version: (await boardOf(id, who)).version,
      ...target,
    }),
  );
type Versions = {
  data: {
    number: number;
    name: string | null;
    actors: { account: { name: string } }[];
  }[];
  hiddenVersions: boolean;
};
const versions = (id: string, who: Name) =>
  ok<Versions>(get(`boards/${id}/versions`, who));
/** Nothing that was before the move shows, and only that it is hidden. */
async function expectBoardHidden(id: string, who: Name) {
  expect(await versions(id, who)).toEqual({
    data: [],
    nextCursor: null,
    hiddenVersions: true,
  });
  expect(await boardOf(id, who)).toMatchObject({
    createdBy: null,
    createdByToken: null,
    createdAt: null,
  });
  const url = `boards/${id}/versions`;
  for (const hidden of [
    `${url}/1/content`,
    `${url}/1/svg`,
    `${url}/1/elements`,
    `${url}/compare?from=1&to=2`,
  ]) {
    await refusal(get(hidden, who), 404);
  }
}
async function expectBoardShown(id: string, who: Name) {
  const { data, hiddenVersions } = await versions(id, who);
  expect(data.map(({ name }) => name)).toContain("alte Fassung");
  expect(hiddenVersions).toBe(false);
  expect(await boardOf(id, who)).toMatchObject({ createdBy: ids.keeper });
}

/** A file of the keeper. */
async function upload(name: string, place = project, folder?: string) {
  const { id } = await ok(
    send(
      "POST",
      `projects/${place}/files?name=${encodeURIComponent(name)}${folder ? `&folder=${folder}` : ""}`,
      "keeper",
      name,
    ),
    201,
  );
  await filesScanned(ws.own);
  return id;
}
const moveFiles = (items: object, target: Target, who: Name = "mover") =>
  ok(send("POST", "files/move", who, { ...items, ...target }));
type Entry = { id: string; addedBy: { id: string } | null; addedAt: unknown };
const entries = async (who: Name, folder?: string) =>
  (
    await ok<{ data: Entry[] }>(
      get(
        `workspaces/${ws.own}/file-entries?limit=100&fields=id,addedBy,addedByToken,addedAt${folder ? `&folder=${folder}` : ""}`,
        who,
      ),
    )
  ).data;
async function expectFileHidden(id: string, who: Name) {
  expect(await ok(get(`files/${id}`, who))).toMatchObject(nobody);
}
const expectFileShown = async (id: string, who: Name) =>
  expect(await ok(get(`files/${id}`, who))).toMatchObject({
    createdBy: ids.keeper,
    updatedBy: ids.keeper,
    createdAt: expect.any(String),
  });

beforeAll(() => {
  const role = (level: string, key: string) =>
    `(SELECT id FROM app.role WHERE workspace_id IS NULL AND level = '${level}' AND key = '${key}')`;
  const at = (
    place: string,
    kind: "project" | "teamspace",
    n: Name,
    key: "manager" | "editor",
    workspace = ws.own,
  ) =>
    `('${place}', '${workspace}', '${kind}', '${ids[n]}', ${role("project", `project_${key}`)})`;
  const inOwn = ["keeper", "mover", "reader", "member"] as const;
  admin(`INSERT INTO app.auth_user (id, name, email, email_verified) VALUES
  ${names.map((n) => `('${ids[n]}', 'Konto ${n}', '${n}-objekte-${run}@buketz.test', true)`).join(",")};
INSERT INTO app.api_token (user_id, name, token_hash, prefix) VALUES
  ${names.map((n) => `('${ids[n]}', 'Agent ${n}', '${tokens[n].hash}', '${tokens[n].displayPrefix}')`).join(",")};
INSERT INTO app.workspace (id, name) VALUES ('${ws.own}', 'Objekte 1 ${run}'), ('${ws.other}', 'Objekte 2 ${run}');
INSERT INTO app.workspace_member (workspace_id, user_id, role_id) VALUES
  ${inOwn.map((n) => `('${ws.own}', '${ids[n]}', ${role("workspace", "member")})`).join(",")},
  ('${ws.other}', '${ids.outsider}', ${role("workspace", "member")});
INSERT INTO app.project (id, workspace_id, name, history_access) VALUES
  ('${project}', '${ws.own}', 'Kunde', 'managers'), ('${gone}', '${ws.own}', 'Weg', 'managers'),
  ('${shared}', '${ws.own}', 'Offen', 'editors'), ('${foreign}', '${ws.other}', 'Fremd', 'editors');
INSERT INTO app.teamspace (id, workspace_id, name) VALUES
  ('${first}', '${ws.own}', 'Eins'), ('${second}', '${ws.own}', 'Zwei');
INSERT INTO app.place_member (place_id, workspace_id, kind, user_id, role_id) VALUES
  ${[
    ...[project, gone, shared].flatMap((id) => [
      at(id, "project", "keeper", "manager"),
      at(id, "project", "mover", "editor"),
    ]),
    at(first, "teamspace", "mover", "manager"),
    at(first, "teamspace", "keeper", "editor"),
    at(first, "teamspace", "reader", "editor"),
    at(second, "teamspace", "mover", "manager"),
    at(foreign, "project", "outsider", "manager", ws.other),
  ].join(",")};
INSERT INTO app.personal (id, workspace_id, owner_id) VALUES ('${personal}', '${ws.own}', '${ids.mover}');
INSERT INTO app.page_type (id, workspace_id, name, position) VALUES ('${type}', '${ws.own}', 'Plan', 2);`);
});

afterAll(() => {
  admin(`DELETE FROM app.auth_rate_limit WHERE split_part(key, '|', 1) IN
  (SELECT id::text FROM app.api_token WHERE user_id IN (${userList}));
DELETE FROM app.job WHERE key IN (SELECT id::text FROM app.content WHERE workspace_id = '${ws.own}');
DELETE FROM app.workspace WHERE id IN ('${ws.own}', '${ws.other}');
DELETE FROM app.auth_user WHERE id IN (${userList});`);
  expect(
    sql(
      `SELECT count(*) FROM app.object_departure WHERE workspace_id = '${ws.own}'`,
    ),
  ).toBe("0");
});

describe("a board moved without the right to its history", () => {
  it("keeps it from everybody who may not see it in the old place", async () => {
    const id = await board("Umzug");
    await refusal(get(`boards/${id}/versions`, "mover"), 403);
    expect(await moveBoard(id, toFirst)).toMatchObject(nobody);
    for (const who of ["mover", "reader"] as const) {
      await expectBoardHidden(id, who);
      expect(await boardOf(id, who)).toMatchObject(nobody);
    }
    await expectBoardShown(id, "keeper");
    for (const who of others) {
      await refusal(get(`boards/${id}/versions`, who), 404);
      await refusal(get(`boards/${id}`, who), 404);
    }
    await refusal(
      send("POST", `boards/${id}/versions/1/restore`, "mover", {}),
      404,
    );
  });

  it("hides it in a personal area, after further moves and after the way back", async () => {
    const id = await board("Wandert");
    // Out of the project only its manager takes it into an area.
    for (const target of [toFirst, toPersonal, toSecond]) {
      await moveBoard(id, target);
      await expectBoardHidden(id, "mover");
    }
    await moveBoard(id, home);
    await refusal(get(`boards/${id}/versions`, "mover"), 403);
    await expectBoardShown(id, "keeper");
    await moveBoard(id, toFirst);
    await expectBoardHidden(id, "mover");
    await expectBoardHidden(id, "reader");
    await expectBoardShown(id, "keeper");
  });

  it("hides it also when it leaves the trash for another place", async () => {
    const id = await board("Papierkorb");
    const { version } = await ok(
      send("DELETE", `boards/${id}`, "mover", undefined, {
        "If-Match": `"${(await boardOf(id, "mover")).version}"`,
      }),
    );
    await ok(
      send("POST", `boards/${id}/restore`, "mover", { version, ...toFirst }),
    );
    await expectBoardHidden(id, "mover");
    await expectBoardShown(id, "keeper");
  });

  it("shows what happens later to who may see the history in the new place", async () => {
    const id = await board("Neu");
    const { version } = await moveBoard(id, toFirst);
    // It does not tell how many there were.
    expect((await saveVersion(id, "neue Fassung", "mover")).number).toBe(1001);
    await ok(
      send("PATCH", `boards/${id}`, "reader", { version, name: "Neuer Name" }),
    );
    for (const who of ["mover", "reader"] as const) {
      const { data, hiddenVersions } = await versions(id, who);
      // An agent keeps a version of its own after a change.
      expect(data.map(({ name }) => name)).toEqual(["neue Fassung", null]);
      expect(JSON.stringify(data)).not.toContain("Konto keeper");
      expect(hiddenVersions).toBe(true);
      expect(await boardOf(id, who)).toMatchObject({
        createdBy: null,
        createdAt: null,
        updatedBy: ids.reader,
      });
    }
    await expectBoardShown(id, "keeper");
  });

  it("counts what was drawn before the move apart from what came after it", async () => {
    const id = await board("Gemischt");
    const draw = (who: Name) =>
      admin(`BEGIN;
UPDATE app.board_head SET revision = revision + 1 WHERE board_id = '${id}';
INSERT INTO app.board_change (board_id, workspace_id, revision, yjs_update, elements, created_by)
  SELECT board_id, workspace_id, revision, '\\x0000', '{}', '${ids[who]}' FROM app.board_head WHERE board_id = '${id}';
COMMIT;`);
    const save = () =>
      Number(
        as(
          "mover",
          `SELECT app.save_board_version('${id}', NULL, 1, '[]', 'automatic', NULL);`,
        ),
      );
    const seen = async (who: Name) =>
      (await versions(id, who)).data.map(({ number, actors }) => [
        number,
        actors.map(({ account }) => account.name),
      ]);
    draw("keeper");
    await moveBoard(id, toFirst);
    // Saved only now, but it holds nothing newer than the move.
    const late = save();
    expect(await seen("mover")).toEqual([]);
    expect(await seen("keeper")).toContainEqual([late, ["Konto keeper"]]);
    await moveBoard(id, home);
    draw("keeper");
    await moveBoard(id, toFirst);
    draw("mover");
    const mixed = save();
    expect(await seen("mover")).toEqual([[mixed, ["Konto mover"]]]);
    expect(await seen("keeper")).toContainEqual([
      mixed,
      ["Konto keeper", "Konto mover"],
    ]);
  });
});

describe("a file moved without the right to its history", () => {
  it("keeps who uploaded it, and when, from everybody who may not see it in the old place", async () => {
    const id = await upload("umzug.txt");
    await expectFileHidden(id, "mover");
    await expectFileShown(id, "keeper");
    await moveFiles({ files: [id] }, toFirst);
    for (const who of ["mover", "reader"] as const) {
      await expectFileHidden(id, who);
      expect((await entries(who)).find((it) => it.id === id)).toEqual({
        ...{ id, addedBy: null, addedByToken: null, addedAt: null },
      });
    }
    await expectFileShown(id, "keeper");
    for (const who of others) await refusal(get(`files/${id}`, who), 404);

    for (const target of [toPersonal, toSecond]) {
      await moveFiles({ files: [id] }, target);
      await expectFileHidden(id, "mover");
    }
    await moveFiles({ files: [id] }, home);
    await expectFileHidden(id, "mover");
    await expectFileShown(id, "keeper");
    await moveFiles({ files: [id] }, toFirst);
    await expectFileHidden(id, "mover");
    await expectFileHidden(id, "reader");
  });

  it("shows a later version to who may see the history in the new place", async () => {
    const id = await upload("version.txt");
    await moveFiles({ files: [id] }, toFirst);
    const { version } = await ok(get(`files/${id}`, "reader"));
    await ok(
      send("POST", `files/${id}/versions?name=version.txt`, "reader", "neu", {
        "If-Match": `"${version}"`,
      }),
      201,
    );
    await filesScanned(ws.own);
    expect(await ok(get(`files/${id}`, "mover"))).toMatchObject({
      createdBy: null,
      createdAt: null,
      updatedBy: ids.reader,
    });
  });

  it("does so also from the trash, with its folder, its page and its board", async () => {
    const trashed = await upload("papierkorb.txt");
    await ok(send("POST", "files/delete", "mover", { files: [trashed] }));
    await ok(
      send("POST", "files/restore", "mover", { files: [trashed], ...toFirst }),
    );

    const folder = await ok(
      send("POST", `projects/${project}/file-folders`, "keeper", {
        name: "Ordner",
      }),
      201,
    );
    const inFolder = await upload("ordner.txt", project, folder.id);
    await moveFiles({ folders: [folder.id] }, toFirst);
    const folderOf = async (who: Name) =>
      (await entries(who)).find(({ id }) => id === folder.id);
    expect(await folderOf("mover")).toMatchObject({
      addedBy: null,
      addedAt: null,
    });
    expect(await folderOf("keeper")).toMatchObject({
      addedBy: { id: ids.keeper },
    });

    const onPage = await upload("seite.txt");
    const page = await ok(
      send("POST", `projects/${project}/pages`, "keeper", {
        title: "Zeigt eine Datei",
        type,
        content: `::file[x]{file="${onPage}"}`,
      }),
      201,
    );
    await ok(
      send("PUT", `pages/${page.id}/place`, "mover", {
        version: page.version,
        ...toFirst,
      }),
    );

    const onBoard = await upload("board.txt");
    await moveBoard(await board("Bild", project, [onBoard]), toFirst);

    for (const id of [trashed, inFolder, onPage, onBoard]) {
      expect(await ok(get(`files/${id}`, "mover"))).toMatchObject({
        ...toFirst,
        ...nobody,
      });
      await expectFileShown(id, "keeper");
    }
  });

  it("does not tell when it was attached to a task", async () => {
    const id = await upload("anhang.txt");
    const task = await ok(
      send("POST", `projects/${project}/tasks`, "keeper", { title: "Aufgabe" }),
      201,
    );
    admin(`BEGIN; SELECT set_config('buketz.acting_account', '${ids.keeper}', true);
INSERT INTO app.task_project (task_id, workspace_id, project_id) VALUES ('${task.id}', '${ws.own}', '${shared}');
INSERT INTO app.task_attachment (task_id, workspace_id, project_id, file_id) VALUES ('${task.id}', '${ws.own}', '${project}', '${id}'); COMMIT;`);
    await moveFiles({ files: [id] }, { projectId: shared });
    const attachedAt = async (who: Name) =>
      (
        await ok<{
          attachments: { file: string; attachedAt: string | null }[];
        }>(get(`tasks/${task.id}?fields=attachments`, who))
      ).attachments.map(({ file, attachedAt: at }) => [file, at]);
    expect(await attachedAt("mover")).toEqual([[id, null]]);
    expect(await attachedAt("keeper")).toEqual([[id, expect.any(String)]]);
  });
});

describe("boards and files moved without the right to their history", () => {
  it("tell nothing of it in the search and the export", async () => {
    const title = `Umzugsobjekt ${run}`;
    const drawn = await board(title);
    const file = await upload(`${title} Datei.txt`);
    await moveBoard(drawn, toFirst);
    await moveFiles({ files: [file] }, toFirst);
    type Hit = { id: string; person: unknown; updatedAt: string | null };
    const find = async (who: Name, more = "") =>
      (
        await ok<{ data: Hit[] }>(
          get(
            `search?q=${encodeURIComponent(title)}&fields=id,person,updatedAt${more}`,
            who,
          ),
        )
      ).data;
    const found = await find("mover");
    for (const id of [drawn, file]) {
      expect(found).toContainEqual({ id, person: null, updatedAt: null });
    }
    expect(await find("mover", `&person=${ids.keeper}`)).toEqual([]);
    expect(
      (await find("keeper", `&person=${ids.keeper}`)).map(({ id }) => id),
    ).toContain(file);

    const exported = async (who: Name) => {
      const { boards, files } = await ok<{ boards: Doc[]; files: Doc[] }>(
        get(`workspaces/${ws.own}/export`, who),
      );
      return {
        board: boards.find(({ id }) => id === drawn)!,
        file: files.find(({ id }) => id === file)!,
      };
    };
    const past = {
      ...{ createdAt: null, createdBy: null, createdByAgent: null },
      ...{ updatedAt: null, updatedBy: null, updatedByAgent: null },
    };
    const mine = await exported("mover");
    expect(mine.board).toMatchObject({
      ...past,
      versions: [],
      hiddenVersions: true,
    });
    expect(mine.file).toMatchObject({
      ...past,
      versions: [{ number: 1, createdBy: null, createdAt: null }],
    });
    expect(JSON.stringify(mine)).not.toContain(ids.keeper);
    expect(await exported("keeper")).toMatchObject({
      board: { createdBy: { id: ids.keeper }, hiddenVersions: false },
      file: {
        createdBy: { id: ids.keeper },
        versions: [{ createdBy: { id: ids.keeper } }],
      },
    });
  });

  it("keep it hidden from everybody when the old place is gone for good", async () => {
    const drawn = await board("Bleibt", gone);
    const file = await upload("bleibt.txt", gone);
    await moveBoard(drawn, toFirst);
    await moveFiles({ files: [file] }, toFirst);
    await expectBoardShown(drawn, "keeper");
    await expectFileShown(file, "keeper");
    admin(`BEGIN; DELETE FROM app.project WHERE id = '${gone}';
DELETE FROM app.place WHERE id = '${gone}'; COMMIT;`);
    for (const who of ["keeper", "mover", "reader"] as const) {
      await expectBoardHidden(drawn, who);
      await expectFileHidden(file, who);
    }
  });
});

describe("boards and files moved with the right to their history", () => {
  it("take it along for who may see the history in the new place", async () => {
    const drawn = await board("Mit Recht");
    const file = await upload("mit-recht.txt");
    await moveBoard(drawn, toFirst, "keeper");
    await moveFiles({ files: [file] }, toFirst, "keeper");
    for (const who of ["keeper", "mover", "reader"] as const) {
      await expectBoardShown(drawn, who);
      await expectFileShown(file, who);
    }
  });
});

/** What the runtime role reads for an account that acts in person. */
const as = (who: Name, query: string) =>
  psqlSession(
    "buketz_app",
    `BEGIN; SELECT set_config('buketz.acting_account', '${ids[who]}', true) \\g /dev/null
${query}
COMMIT;`,
  );

describe("the database", () => {
  it("shows the versions, their actors and that some are hidden by the same rule", async () => {
    const id = await board("Tabellen");
    await moveBoard(id, toFirst);
    const rows = (who: Name) =>
      as(
        who,
        `SELECT (SELECT count(*) > 0 FROM board_version WHERE board_id = '${id}')::int
  || ',' || (SELECT count(*) > 0 FROM board_version_actor WHERE board_id = '${id}')::int
  || ',' || app.sees_object_past('${id}', '-infinity')::int
  || ',' || app.sees_object_past('${id}', NULL)::int
  || ',' || app.sees_object_past('${id}', clock_timestamp())::int
  || ',' || app.hides_board_past('${id}')::int;`,
      );
    expect(rows("keeper")).toBe("1,1,1,1,1,0");
    for (const who of ["mover", "reader", ...others] as const) {
      expect(rows(who), who).toBe("0,0,0,0,1,1");
    }
  });

  it("lets nobody read or change where a board was", async () => {
    const id = await board("Herkunft");
    await moveBoard(id, toFirst);
    const stored = () =>
      sql(
        `SELECT string_agg(d::text, ';') FROM app.object_departure d WHERE object_id = '${id}'`,
      );
    const before = stored();
    expect(before).toContain(project);
    for (const who of ["keeper", "mover", "outsider", "stranger"] as const) {
      expect(as(who, "SELECT count(*) FROM object_departure;")).toBe("0");
      as(who, "UPDATE object_departure SET guarded = false;");
      as(who, "DELETE FROM object_departure;");
      expect(
        as(
          who,
          `INSERT INTO object_departure (board_id, workspace_id, left_at, place_id, guarded)
           VALUES ('${id}', '${ws.own}', now(), '${project}', false);`,
        ),
      ).toContain("row-level security");
    }
    expect(stored()).toBe(before);
  });
});
