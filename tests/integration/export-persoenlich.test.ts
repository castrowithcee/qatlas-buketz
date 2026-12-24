import { randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { z } from "zod";
import type { personalExportSchema } from "@/lib/api/endpoints/persoenlich";
import { workspaceExportSchema } from "@/lib/api/endpoints/workspace-export";
import { pageArchiveManifestSchema } from "@/lib/export/page-format";
import { addPersonalMember } from "@/lib/personal";
import { addProjectMember } from "@/lib/projects";
import { createStorageKey } from "@/lib/storage";
import { createApiTokenValue } from "@/lib/tokens/token";
import {
  acting,
  actor,
  admin,
  call,
  ids,
  newPage,
  ok,
  role,
  roleId,
  setUp,
  sql,
  status,
  tearDown,
  team,
  tokens,
  ws,
  type Doc,
  type Name,
} from "./persoenlicher-bereich-daten";
import {
  baseUrl,
  compose,
  filesScanned,
  killWorker,
  psqlConnection,
  startWorker,
  waitFor,
} from "./stack";
import { unpacked } from "./unpacked";

// The export of the own personal area through the API and the worker of the stack: what is in it, who
// gets it, and what is left of it. The operations that take a session run through psql-db.ts.
vi.mock("@/lib/db", async () => import("./psql-db"));

const run = randomBytes(4).toString("hex");
/** Content of the team, which must be nowhere in the archive. */
const SECRET = `teamgeheimnis${run}`;
const EXPORT = `/workspaces/${ws.own}/personal-area/export`;
const place = { area: "", project: "", empty: "" };
const page = {} as Record<
  "top" | "below" | "team" | "project" | "friend",
  string
>;
const board = {} as Record<"own" | "project", string>;
const task = {} as Record<"own" | "sub" | "friend" | "shared", string>;
const file = {} as Record<"own" | "project" | "friend", string>;

const limited = {
  withoutPersonal: createApiTokenValue(),
  onePlace: createApiTokenValue(),
  readOnly: createApiTokenValue(),
};
const tokenIds = {
  withoutPersonal: randomUUID(),
  onePlace: randomUUID(),
  readOnly: randomUUID(),
};

type State = z.infer<typeof personalExportSchema>;
type Who = Parameters<typeof call>[0];
const start = (who: Who = "member") =>
  ok<State>(call(who, "POST", EXPORT), 201);
const rowOf = (n: Name) => {
  const row = sql(
    `SELECT status || ' ' || storage_key FROM app.personal_export WHERE workspace_id = '${ws.own}' AND account_id = '${ids[n]}'`,
  );
  const [state, key] = row.split(" ");
  return row === "" ? null : { state: state!, key: key! };
};
async function finished(n: Name = "member") {
  const row = await waitFor(
    async () => rowOf(n),
    (found) => found?.state !== "pending",
    90_000,
    200,
  );
  expect(row?.state).toBe("ready");
  return row!.key;
}
async function download(who: Who = "member") {
  const response = await call(who, "GET", `${EXPORT}/content`);
  const content = Buffer.from(await response.arrayBuffer());
  expect(response.status, content.toString("utf8", 0, 500)).toBe(200);
  return { response, content };
}
const inApp = (command: string) =>
  compose(["exec", "-T", "app", "sh", "-c", command]).trim();
const isStored = (key: string) =>
  inApp(`test -e '/data/files/${key}' && echo yes || echo no`) === "yes";
/** Lets the worker end what is over and delete everything that is due from the storage. */
async function cleanUp() {
  const job = sql(
    "INSERT INTO app.job (type) VALUES ('files.cleanup') RETURNING id",
  );
  await waitFor(
    async () => sql(`SELECT status FROM app.job WHERE id = ${job}`),
    (state) => state === "done",
    60_000,
    200,
  );
}
const setLocked = (n: Name, locked: boolean) =>
  admin(
    `UPDATE app.auth_user SET locked_at = ${locked ? "now()" : "NULL"} WHERE id = '${ids[n]}';`,
  );
const setRole = (n: Name, key: string) =>
  admin(
    `UPDATE app.workspace_member SET role_id = ${role(key)} WHERE workspace_id = '${ws.own}' AND user_id = '${ids[n]}';`,
  );

/** Runs fn while the worker waits in the middle of an export, before it reads the folders for files. */
async function whileExporting(fn: () => Promise<void> | void) {
  const { stdin } = psqlConnection("postgres");
  stdin!.write("BEGIN; LOCK TABLE app.file_folder IN ACCESS EXCLUSIVE MODE;\n");
  const locks = (granted: boolean) =>
    Number(
      sql(
        `SELECT count(*) FROM pg_locks WHERE relation = 'app.file_folder'::regclass AND granted = ${granted}`,
      ),
    );
  try {
    await waitFor(async () => locks(true), Boolean, 30_000, 100);
    await start();
    expect(await waitFor(async () => locks(false), Boolean, 30_000, 100)).toBe(
      1,
    );
    await fn();
  } finally {
    stdin!.write("ROLLBACK;\n");
    stdin!.end();
  }
}

const idsOf = (query: string) => sql(query).split("\n").filter(Boolean).sort();
const inArea = (id: string) =>
  `${id} IN (SELECT pl.id FROM app.place pl WHERE '${place.area}' IN (pl.id, pl.area_id))`;

beforeAll(async () => {
  setUp();
  const made = async (path: string, body: object, who: Name = "member") =>
    (await ok(call(who, "POST", path, body), 201)).id;
  const upload = async (path: string, name: string, who: Name = "member") =>
    (
      await ok(
        call(who, "POST", `/${path}/files?name=${name}`, `Inhalt ${name}`),
        201,
      )
    ).id;

  place.area = (
    await ok(call("member", "PUT", `/workspaces/${ws.own}/personal-area`))
  ).id;
  for (const [key, name] of [
    ["project", "Garten/Haus"],
    ["empty", "Leer"],
  ] as const) {
    place[key] = await made(`/workspaces/${ws.own}/projects`, {
      name,
      personal: true,
    });
  }
  const editor = { userId: ids.friend, roleId: roleId("project_editor") };
  expect(await addPersonalMember(actor("member"), place.area, editor)).toEqual({
    status: "added",
  });
  expect(
    await addProjectMember(actor("member"), place.project, editor),
  ).toEqual({ status: "added" });

  const area = `personal-areas/${place.area}`;
  const project = `projects/${place.project}`;
  file.own = await upload(area, "eigene.txt");
  file.project = await upload(project, "plan.txt");
  file.friend = await upload(area, "vom-gast.txt", "friend");
  await filesScanned(ws.own);

  page.team = await made(
    `/teamspaces/${team.teamspace}/pages`,
    newPage("Teamwissen", SECRET),
  );
  page.top = await made(
    `/${area}/pages`,
    newPage(
      "Notizen",
      `Siehe :ref[x]{page="${page.team}"}\n\n::file[x]{file="${file.own}"}\n\n::file[x]{file="${team.file}"}`,
    ),
  );
  page.below = await made(`/${area}/pages`, {
    ...newPage("Unterseite", "Tiefer"),
    parentId: page.top,
  });
  page.friend = await made(
    `/${area}/pages`,
    newPage("Vom Gast", "Beitrag"),
    "friend",
  );
  page.project = await made(
    `/${project}/pages`,
    newPage("Beete", `:ref[x]{page="${page.top}"}`),
  );

  await made(`/teamspaces/${team.teamspace}/boards`, { name: SECRET });
  board.own = await made(`/${area}/boards`, { name: "Skizze" });
  board.project = await made(`/${project}/boards`, { name: "Beetplan" });

  task.own = await made(`/${project}/tasks`, { title: "Graben" });
  task.sub = await made(`/${project}/tasks`, { title: "Schaufel holen" });
  await ok(
    call("member", "PUT", `/tasks/${task.sub}/parent`, {
      version: 1,
      parent: task.own,
    }),
  );
  task.friend = await made(
    `/${project}/tasks`,
    { title: "Mithelfen" },
    "friend",
  );
  await made(
    `/tasks/${task.own}/comments`,
    { body: "Kommentar des Gasts" },
    "friend",
  );
  task.shared = await made(`/projects/${team.project}/tasks`, {
    title: SECRET,
    description: SECRET,
  });
  await ok(
    call("member", "PUT", `/tasks/${task.shared}/projects/${place.project}`, {
      version: Number(
        sql(`SELECT version FROM app.task WHERE id = '${task.shared}'`),
      ),
    }),
  );
  admin(`INSERT INTO app.file_folder (workspace_id, place_id, name) VALUES ('${ws.own}', '${place.area}', 'Ablage');
INSERT INTO app.api_token (id, user_id, name, token_hash, prefix, read_only, workspace_ids, project_ids, excludes_personal) VALUES
  ('${tokenIds.withoutPersonal}', '${ids.member}', 'ohne', '${limited.withoutPersonal.hash}', 'o', false, NULL, NULL, true),
  ('${tokenIds.onePlace}', '${ids.member}', 'ort', '${limited.onePlace.hash}', 'p', false, '{}', '{${place.area}}', false),
  ('${tokenIds.readOnly}', '${ids.member}', 'lesen', '${limited.readOnly.hash}', 'r', true, NULL, NULL, false);`);
}, 180_000);

afterAll(() => {
  sql(
    `DELETE FROM app.job WHERE type = 'personal-exports.run' AND payload ->> 'workspaceId' = '${ws.own}'`,
  );
  tearDown();
});

describe("the archive", () => {
  let entries: Map<string, Buffer>;
  let document: z.infer<typeof workspaceExportSchema> & Record<string, unknown>;
  const text = (name: string) => entries.get(name)!.toString();

  beforeAll(async () => {
    expect(await start()).toMatchObject({
      status: "pending",
      size: null,
      expiresAt: null,
    });
    expect(await status(call("member", "POST", EXPORT))).toBe(409);
    await finished();
    const { response, content } = await download();
    entries = await unpacked(content);
    document = JSON.parse(text("export.json"));

    const state = await ok<State>(call("member", "GET", EXPORT));
    expect(state).toMatchObject({ status: "ready", size: content.length });
    const lasts = Date.parse(state.expiresAt!) - Date.parse(state.finishedAt!);
    expect(lasts).toBe(24 * 60 * 60_000);
    expect(response.headers.get("content-type")).toBe("application/zip");
    expect(response.headers.get("content-disposition")).toContain("attachment");
  }, 180_000);

  it("holds everything that the area and its projects have", () => {
    workspaceExportSchema.parse(document);
    const listed = (list: { id: string }[]) => list.map(({ id }) => id).sort();
    expect(listed(document.projects)).toEqual(
      [place.project, place.empty].sort(),
    );
    const pages = idsOf(
      `SELECT p.id FROM app.page p WHERE p.deleted_at IS NULL AND ${inArea("p.place_id")}`,
    );
    expect(pages).toHaveLength(4);
    expect(listed(document.pages)).toEqual(pages);
    expect(listed(document.files)).toEqual(
      idsOf(
        `SELECT f.id FROM app.file f WHERE f.deleted_at IS NULL AND ${inArea("f.place_id")}`,
      ),
    );
    expect(listed(document.fileFolders)).toEqual(
      idsOf(`SELECT d.id FROM app.file_folder d WHERE ${inArea("d.place_id")}`),
    );
    expect(listed(document.tasks)).toEqual(
      idsOf(
        `SELECT tp.task_id FROM app.task_project tp WHERE tp.grants AND ${inArea("tp.project_id")}`,
      ),
    );
    expect(listed(document.boards)).toEqual([board.own, board.project].sort());
    expect(listed(document.boards)).toEqual(
      idsOf(
        `SELECT b.id FROM app.board b WHERE b.deleted_at IS NULL AND ${inArea("b.place_id")}`,
      ),
    );
    expect(document.boards.find(({ id }) => id === board.own)).toMatchObject({
      personalId: place.area,
      projectId: null,
      content: { type: "excalidraw", elements: [] },
      versions: expect.any(Array),
    });
    for (const [id, name] of [
      [board.own, "Skizze"],
      [board.project, "Beetplan"],
    ]) {
      expect(JSON.parse(text(`boards/${id}/${name}.excalidraw`))).toEqual(
        document.boards.find((it) => it.id === id)!.content,
      );
    }
    expect(document.personalArea).toMatchObject({ id: place.area });
    expect(document.pages.find(({ id }) => id === page.below)).toMatchObject({
      personalId: place.area,
      projectId: null,
      parentId: page.top,
      content: { type: "doc" },
    });
    expect(document.tasks.find(({ id }) => id === task.sub)?.parent).toBe(
      task.own,
    );

    expect(JSON.parse(text("missing.json"))).toEqual({ files: [], boards: [] });
    for (const [id, name] of [
      [file.own, "eigene.txt"],
      [file.project, "plan.txt"],
      [file.friend, "vom-gast.txt"],
    ]) {
      expect(text(`files/${id}/${name}`)).toBe(`Inhalt ${name}`);
    }
  });

  it("holds what an invited account has added", () => {
    const by = (list: { id: string; createdBy: unknown }[], id: string) =>
      list.find((it) => it.id === id)?.createdBy;
    const friend = { id: ids.friend, name: "Konto friend" };
    expect(by(document.pages, page.friend)).toEqual(friend);
    expect(by(document.tasks, task.friend)).toEqual(friend);
    expect(by(document.files, file.friend)).toEqual(friend);
    expect(
      document.tasks.find(({ id }) => id === task.own)?.comments,
    ).toMatchObject([{ body: "Kommentar des Gasts" }]);
  });

  it("names catalog entries only as far as something there has them", () => {
    const { statuses, "task-types": types } = document.catalogs;
    expect(statuses!.map(({ id }) => id)).toEqual([
      ...new Set(document.tasks.map(({ status }) => status)),
    ]);
    expect(types).toEqual([]);
    expect(document.teamspaces).toEqual([]);
  });

  it("has a task of the team only as a reference, and nothing of the content of the team", async () => {
    expect(document.taskReferences).toEqual([
      {
        id: task.shared,
        projects: [
          { id: place.project, section: null, position: expect.any(String) },
        ],
      },
    ]);
    const contents: [string, Buffer][] = [];
    for (const [name, content] of entries) {
      contents.push([name, content]);
      if (name.startsWith("pages/"))
        contents.push(...(await unpacked(content)));
    }
    expect(contents.length).toBeGreaterThan(entries.size);
    for (const [name, content] of contents) {
      expect(content.includes(SECRET), name).toBe(false);
    }
  });

  it("has the tasks of every project as a CSV that the import reads", async () => {
    const csv = entries.get("tasks/Garten-Haus.csv")!;
    for (const id of [task.own, task.sub, task.friend])
      expect(csv.includes(id)).toBe(true);
    expect(csv.includes(task.shared)).toBe(false);
    expect(entries.has("tasks/Leer.csv")).toBe(true);
    expect(
      await ok(
        call(
          "member",
          "POST",
          `/projects/${place.empty}/imports/csv/analysis`,
          {
            file: csv.toString("base64"),
          },
        ),
      ),
    ).toMatchObject({ delimiter: ";", rows: 3 });
  });

  it("has the pages of every place as an archive that the import reads", async () => {
    expect(
      [...entries.keys()].filter((name) => name.startsWith("pages/")),
    ).toEqual(["pages/Persönlicher Bereich.zip", "pages/Garten-Haus.zip"]);
    const archive = entries.get("pages/Persönlicher Bereich.zip")!;
    const inside = await unpacked(archive);
    const manifest = pageArchiveManifestSchema.parse(
      JSON.parse(inside.get("manifest.json")!.toString()),
    );
    expect(manifest.source.kind).toBe("personal");
    expect(manifest.pages.map(({ origin }) => origin).sort()).toEqual(
      [page.top, page.below, page.friend].sort(),
    );
    // The file of the team keeps its name alone.
    expect(manifest.files.map(({ origin }) => origin)).toEqual([file.own]);
    expect(manifest.outside).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ kind: "file", title: "Team.txt" }),
        expect.objectContaining({ kind: "page", title: "Teamwissen" }),
      ]),
    );
    const first = manifest.pages.find(({ origin }) => origin === page.below)!;
    expect(inside.get(first.markdown!)!.toString()).toContain("Tiefer");
    expect(inside.get(first.html!)!.toString()).toContain("Tiefer");

    type Import = { id: string; version: number };
    let own = await ok<Import>(
      call("member", "POST", `/projects/${place.empty}/page-imports`, {
        source: "x",
      }),
      201,
    );
    const at = `/page-imports/${own.id}`;
    const uploaded = await fetch(new URL(`/api/v1${at}/archive`, baseUrl), {
      method: "POST",
      headers: {
        Authorization: `Bearer ${tokens.member.token}`,
        "Idempotency-Key": randomUUID(),
      },
      body: new Uint8Array(archive),
    });
    expect(uploaded.status, await uploaded.text()).toBe(201);
    for (const [step, result] of [
      ["reading", "read"],
      ["preview", "previewed"],
      ["execution", "executed"],
    ] as const) {
      own = await ok(call("member", "GET", at));
      await ok(
        call("member", "POST", `${at}/${step}`, undefined, {
          "If-Match": `"${own.version}"`,
        }),
      );
      const reached = await waitFor(
        async () =>
          sql(`SELECT status FROM app.page_import WHERE id = '${own.id}'`),
        (now) => !["reading", "previewing", "executing"].includes(now),
        90_000,
        200,
      );
      expect(reached).toBe(result);
    }
    expect(
      idsOf(
        `SELECT p.title || '<' || COALESCE(o.title, '') FROM app.page p LEFT JOIN app.page o ON o.id = p.parent_id WHERE p.place_id = '${place.empty}'`,
      ),
    ).toEqual(["Notizen<", "Unterseite<Notizen", "Vom Gast<"]);
    expect(
      sql(`SELECT name FROM app.file WHERE place_id = '${place.empty}'`),
    ).toBe("eigene.txt");
  });
});

describe("somebody else", () => {
  let key = "";
  beforeAll(async () => {
    await start();
    key = await finished();
  }, 120_000);

  const operations = [
    ["POST", EXPORT],
    ["GET", EXPORT],
    ["GET", `${EXPORT}/content`],
    ["DELETE", EXPORT],
  ] as const;

  it.each<Name>(["owner", "admin", "friend", "guest", "outsider", "instance"])(
    "cannot start, see, load or discard it: %s",
    async (who) => {
      for (const [method, path] of operations) {
        expect(await status(call(who, method, path)), `${method} ${path}`).toBe(
          404,
        );
      }
      expect(acting(who, "SELECT count(*) FROM app.personal_export;")).toBe(
        "0",
      );
      expect(rowOf("member")).toEqual({ state: "ready", key });
    },
  );

  it("only ever gets the export of the own area", async () => {
    await ok(call("owner", "PUT", `/workspaces/${ws.own}/personal-area`));
    await start("owner");
    await finished("owner");
    const found = await unpacked((await download("owner")).content);
    const document = JSON.parse(found.get("export.json")!.toString());
    expect(document.exportedBy.id).toBe(ids.owner);
    expect([
      document.projects,
      document.pages,
      document.boards,
      document.tasks,
      document.files,
    ]).toEqual([[], [], [], [], []]);
    await ok(call("owner", "DELETE", EXPORT), 204);
  });

  it("does not reach it with a token that leaves the area or other places out", async () => {
    for (const token of [limited.withoutPersonal, limited.onePlace]) {
      for (const [method, path] of operations) {
        expect(
          await status(call(token, method, path)),
          `${method} ${path}`,
        ).toBe(404);
      }
    }
    expect(await status(call(limited.readOnly, "POST", EXPORT))).toBe(403);
    expect(
      await status(call(limited.readOnly, "GET", `${EXPORT}/content`)),
    ).toBe(200);
  });
});

describe("the account", () => {
  it("can still export the area when it may no longer have one", async () => {
    const own = [page.top, page.below, page.friend, page.project];
    setRole("member", "guest");
    try {
      await start();
      await finished();
      const found = await unpacked((await download()).content);
      const { pages } = JSON.parse(found.get("export.json")!.toString());
      const listed = (pages as { id: string }[]).map(({ id }) => id);
      expect(listed).toEqual(expect.arrayContaining(own));
    } finally {
      setRole("member", "member");
    }
  });

  it("gets nothing while it is locked", async () => {
    await start();
    await finished();
    setLocked("member", true);
    try {
      for (const path of [EXPORT, `${EXPORT}/content`]) {
        expect(await status(call("member", "GET", path))).toBe(401);
      }
    } finally {
      setLocked("member", false);
    }
    await download();
  });

  it.each([
    [
      "it is locked",
      () => setLocked("member", true),
      () => setLocked("member", false),
    ],
    [
      "it discards the export",
      () => ok(call("member", "DELETE", EXPORT), 204),
      () => {},
    ],
  ])("leaves nothing of a running export when %s", async (_what, end, undo) => {
    let key = "";
    try {
      await whileExporting(async () => {
        key = rowOf("member")!.key;
        await end();
      });
      const left = await waitFor(
        async () =>
          sql(
            `SELECT count(*) FROM app.job WHERE type = 'personal-exports.run' AND status IN ('queued', 'running') AND payload ->> 'workspaceId' = '${ws.own}'`,
          ),
        (count) => count === "0",
        60_000,
        200,
      );
      expect(left).toBe("0");
      expect(rowOf("member")).toBeNull();
      expect(isStored(key)).toBe(false);
    } finally {
      undo();
    }
    expect(await status(call("member", "GET", EXPORT))).toBe(404);
  });

  it("loses it with the membership", async () => {
    await start();
    const key = await finished();
    admin(
      `DELETE FROM app.workspace_member WHERE workspace_id = '${ws.own}' AND user_id = '${ids.member}';`,
    );
    try {
      expect(rowOf("member")).toBeNull();
      expect(await status(call("member", "GET", `${EXPORT}/content`))).toBe(
        404,
      );
      await cleanUp();
      expect(isStored(key)).toBe(false);
    } finally {
      admin(
        `INSERT INTO app.workspace_member (workspace_id, user_id, role_id) VALUES ('${ws.own}', '${ids.member}', ${role("member")});`,
      );
    }
  });
});

describe("the stored archive", () => {
  it("goes when its time is over", async () => {
    await start();
    const key = await finished();
    await cleanUp();
    expect(isStored(key)).toBe(true);
    sql(
      `UPDATE app.personal_export SET expires_at = now() WHERE storage_key = '${key}'`,
    );
    for (const path of [EXPORT, `${EXPORT}/content`]) {
      expect(await status(call("member", "GET", path))).toBe(404);
    }
    await cleanUp();
    expect(rowOf("member")).toBeNull();
    expect(isStored(key)).toBe(false);
  });

  it("goes when another one takes its place", async () => {
    await start();
    const before = await finished();
    await start();
    const after = await finished();
    expect(after).not.toBe(before);
    await cleanUp();
    expect([before, after].map(isStored)).toEqual([false, true]);
  });

  it("is there once after the worker crashed", async () => {
    let key = "";
    await whileExporting(async () => {
      key = rowOf("member")!.key;
      await killWorker();
    });
    // As if the time after which a job counts as abandoned were over.
    sql(
      `UPDATE app.job SET locked_at = now() - interval '1 hour' WHERE type = 'personal-exports.run' AND status = 'running'`,
    );
    await startWorker();
    expect(await finished()).toBe(key);
    expect(isStored(key)).toBe(true);
    await download();
  }, 240_000);
});

describe("an area with many large files", () => {
  const FILES = 40;
  const SIZE = 8 * 1024 * 1024;
  const peak = () =>
    Number(
      compose([
        "exec",
        "-T",
        "worker",
        "sh",
        "-c",
        "grep VmHWM /proc/1/status",
      ]).replace(/\D/g, ""),
    ) * 1024;

  it("does not go through the memory of the worker", async () => {
    const { id: area } = await ok<Doc>(
      call("colleague", "PUT", `/workspaces/${ws.own}/personal-area`),
    );
    const files = Array.from({ length: FILES }, () => ({
      id: randomUUID(),
      key: createStorageKey(),
    }));
    inApp(
      files
        .map(
          ({ key }) =>
            `mkdir -p "$(dirname /data/files/${key})" && head -c ${SIZE} /dev/zero > /data/files/${key}`,
        )
        .join(" && "),
    );
    admin(`BEGIN;
INSERT INTO app.file (id, workspace_id, personal_id, name) VALUES
  ${files.map(({ id }) => `('${id}', '${ws.own}', '${area}', 'gross.bin')`).join(",")};
INSERT INTO app.file_version (file_id, workspace_id, number, name, content_type, size, sha256, storage_key) VALUES
  ${files.map(({ id, key }) => `('${id}', '${ws.own}', 1, 'gross.bin', 'application/octet-stream', ${SIZE}, repeat('0', 64), '${key}')`).join(",")};
COMMIT;`);

    const before = peak();
    await start("colleague");
    await finished("colleague");
    expect(peak() - before).toBeLessThan((FILES * SIZE) / 2);

    const response = await call("colleague", "GET", `${EXPORT}/content`);
    let size = 0;
    for await (const chunk of response.body!) size += chunk.length;
    const state = await ok<State>(call("colleague", "GET", EXPORT));
    expect(size).toBe(state.size);
    expect(size).toBeGreaterThan(FILES * SIZE);
    await ok(call("colleague", "DELETE", EXPORT), 204);
  }, 240_000);
});
