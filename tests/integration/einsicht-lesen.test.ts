import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { GET } from "@/app/api/inspections/[inspectionId]/files/[fileId]/content/route";
import type { Actor } from "@/lib/auth/actor";
import {
  inspectedFileContentPath,
  inspectionPath,
  pagePath,
  taskPath,
} from "@/lib/auth/routes";
import { duplicateBoard, openBoard } from "@/lib/boards";
import {
  BoardDocument,
  DEFAULT_APP_STATE,
  fileOf,
  lookOf,
  type BoardElement,
} from "@/lib/boards/format";
import {
  attachFile,
  beginUpload,
  getDownload,
  receiveUpload,
  releaseUpload,
} from "@/lib/files";
import {
  copyInspectedBoard,
  copyInspectedFile,
  copyInspectedPage,
  copyInspectedTask,
  endInspection,
  getInspectedArea,
  getInspectedBoard,
  getInspectedFile,
  getInspectedPage,
  getInspectedProject,
  getInspectedTask,
  listInspectedComments,
  listInspectedFiles,
  listInspectedTasks,
  listInspectionLog,
  startInspection,
  type CopyTarget,
} from "@/lib/inspection";
import { createPage, prepareNewBlocks, readPageContent } from "@/lib/pages";
import type { Target } from "@/lib/pages/collab";
import { FORMAT_VERSION } from "@/lib/pages/format/types";
import { openPersonal } from "@/lib/personal";
import { createOwnProject } from "@/lib/projects/own";
import { addComment, addTaskToProject, createTask, getTask } from "@/lib/tasks";
import { createApiTokenValue } from "@/lib/tokens/token";
import setupConverter from "../build-page-converter";
import {
  acting,
  actor,
  admin,
  ids,
  role,
  setUp,
  sql,
  team,
  tearDown,
  tokens,
  ws,
} from "./persoenlicher-bereich-daten";
import { baseUrl, waitFor } from "./stack";

// What whoever inspects a personal area reads and copies, and that none of it goes without its entry
// in the log. The operations run against the runtime role through psql-db.ts, the contents of files
// lie in a folder of this process, which the worker of the stack does not have.
vi.mock("@/lib/db", async () => import("./psql-db"));
vi.mock("@/lib/auth/access", () => ({
  getSessionActor: async (headers: Headers) => {
    const accountId = headers.get("x-account");
    return accountId ? { accountId } : null;
  },
}));

const INSTANCE = "https://einsicht.example";
const storage = mkdtempSync(join(tmpdir(), "einsicht-"));
const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
  "base64",
);

const member = actor("member");
const owner = actor("owner");
/** The second one with the right, and with the inspection of somebody else. */
const partner: Actor = { accountId: randomUUID() };
const ownerToken: Actor = { ...owner, tokenId: randomUUID() };

const at = { area: "", project: "", ownersProject: "" };
const page = { shown: "", hidden: "", below: "" };
const file = { image: "", notes: "", plan: "", pending: "", trashed: "" };
const task = { own: "" };
let board = "";
let inspection = "";
/** What stands in each object and nowhere in its title. */
const inside = {
  page: "Mittwochswort",
  hidden: "Geheimtext",
  board: "Brettwort",
  task: "Fadenwort",
  comment: "Marktwort",
  notes: "Notizwort",
  plan: "Planwort",
};
const block = (n: number) => `block000000${n}`;

const upload = async (
  target: { personalId: string } | { projectId: string },
  name: string,
  content: Buffer,
) => {
  const begun = await beginUpload(member, { ...target, name });
  if (begun.status !== "begun") throw new Error(begun.status);
  const received = await receiveUpload(
    begun.upload,
    (async function* () {
      yield content;
    })(),
  );
  const released = await releaseUpload(member, begun.upload, received!);
  if (released.status !== "released") throw new Error(released.status);
  return released.file.id;
};
const newPage = async (
  title: string,
  content: object[] = [],
  newTargets: Target[] = [],
  parentId?: string,
) => {
  const json = JSON.stringify({
    formatVersion: FORMAT_VERSION,
    type: "doc",
    content,
  });
  const prepared = await prepareNewBlocks({ json, newTargets });
  if (prepared.status !== "prepared") {
    throw new Error(JSON.stringify(prepared.error));
  }
  const created = await createPage(
    member,
    { kind: "personal", id: at.area },
    {
      title,
      type: sql(
        `SELECT id FROM app.page_type WHERE workspace_id = '${ws.own}' AND active ORDER BY position LIMIT 1`,
      ),
      content: prepared.content,
      parentId,
    },
  );
  if (created.status !== "created") throw new Error(created.status);
  return created.page.id;
};
const newTask = async (
  projectId: string,
  input: Parameters<typeof createTask>[2],
) => {
  const created = await createTask(member, projectId, input);
  if (created.status !== "created") throw new Error(created.status);
  return created.task;
};
/** Lets the worker follow what was written, so that nothing it does is taken for something else. */
const settled = async () => {
  const open = `FROM app.job WHERE type IN ('page_content', 'board_content') AND status IN ('queued', 'running')
    AND key IN (SELECT id::text FROM app.page WHERE workspace_id = '${ws.own}'
                UNION ALL SELECT id::text FROM app.board WHERE workspace_id = '${ws.own}')`;
  admin(
    `UPDATE app.job SET run_at = now() WHERE id IN (SELECT id ${open}) AND status = 'queued';`,
  );
  const left = await waitFor(
    async () => sql(`SELECT count(*) ${open}`),
    (count) => count === "0",
    60_000,
    200,
  );
  expect(left).toBe("0");
};

const open = async (who = owner) => {
  const started = await startInspection(who, ws.own, {
    memberId: ids.member,
    reason: "Vertretung",
    until: null,
  });
  if (!("id" in started)) throw new Error(started.status);
  return started.id;
};
/** Kind of the entry with kind and id of the object, the oldest first. */
const entries = (kind: "object_opened" | "copied", of = inspection) =>
  sql(
    `SELECT object_kind || ' ' || object_id FROM app.inspection_event WHERE inspection_id = '${of}' AND kind = '${kind}' ORDER BY seq`,
  )
    .split("\n")
    .filter(Boolean);
/** As if nothing had been opened for a while: each object gets a new entry then. */
const forget = () =>
  admin(
    `UPDATE app.inspection_event SET at = at - interval '1 hour' WHERE workspace_id = '${ws.own}';`,
  );
/** What reading or copying adds to the log. */
const noted = async <T>(fn: () => Promise<T>) => {
  forget();
  const count = {
    opened: entries("object_opened").length,
    copied: entries("copied").length,
  };
  const value = await fn();
  return {
    value,
    opened: entries("object_opened").slice(count.opened),
    copied: entries("copied").slice(count.copied),
  };
};
const everything = { limit: 50, after: null };

beforeAll(async () => {
  setupConverter();
  vi.stubEnv("PUBLIC_URL", INSTANCE);
  vi.stubEnv("BETTER_AUTH_SECRET", "x".repeat(32));
  vi.stubEnv("STORAGE_DRIVER", "filesystem");
  vi.stubEnv("STORAGE_PATH", storage);
  vi.stubEnv("VIRUS_SCAN", "0");
  setUp();
  const people = `'${ids.owner}', '${partner.accountId}'`;
  admin(`INSERT INTO app.auth_user (id, name, email, email_verified)
  VALUES ('${partner.accountId}', 'Konto partner', 'partner-${partner.accountId}@buketz.test', true);
INSERT INTO app.workspace_member (workspace_id, user_id, role_id) VALUES ('${ws.own}', '${partner.accountId}', ${role("owner")});
INSERT INTO app.auth_two_factor (secret, backup_codes, user_id, verified) SELECT 's', 'b', id, true FROM app.auth_user WHERE id IN (${people});
UPDATE app.auth_user SET two_factor_enabled = true WHERE id IN (${people});
INSERT INTO app.api_token (id, user_id, name, token_hash, prefix)
  VALUES ('${ownerToken.tokenId}', '${ids.owner}', 'einsicht', '${createApiTokenValue().hash}', 'bkz_');`);
  for (const who of [member, owner]) {
    const result = await openPersonal(who, ws.own);
    if (result.status !== "open") throw new Error(result.status);
    if (who === member) at.area = result.personal.id;
    const created = await createOwnProject(who, ws.own, "Zitherbau");
    if (created.status !== "created") throw new Error(created.status);
    at[who === member ? "project" : "ownersProject"] = created.project.id;
  }

  const area = { personalId: at.area };
  file.image = await upload(area, "Zither.png", PNG);
  file.trashed = await upload(area, "Verworfen.png", PNG);
  file.pending = await upload(area, "Neu.png", PNG);
  file.notes = await upload(area, "Noten.txt", Buffer.from(inside.notes));
  file.plan = await upload(
    { projectId: at.project },
    "Plan.txt",
    Buffer.from(inside.plan),
  );
  admin(`UPDATE app.file SET deleted_at = now() WHERE id = '${file.trashed}';
UPDATE app.file_version SET scan_state = 'pending' WHERE file_id = '${file.pending}';
UPDATE app.file SET only_for = '${ids.member}' WHERE id = '${file.pending}';`);

  const text = (value: string, href?: string) => ({
    type: "text",
    text: value,
    ...(href && { marks: [{ type: "link", attrs: { href } }] }),
  });
  page.hidden = await newPage("Geheimseite", [
    {
      type: "paragraph",
      attrs: { id: block(0) },
      content: [text(inside.hidden)],
    },
  ]);
  const hiddenPath = `${INSTANCE}${pagePath(ws.own, { kind: "personal", id: at.area }, page.hidden)}`;
  const reference = (kind: Target["kind"], target: string) => ({
    type: "reference",
    attrs: { kind, target },
  });
  page.shown = await newPage(
    "Zitherprobe",
    [
      {
        type: "paragraph",
        attrs: { id: block(1) },
        content: [
          text(`${inside.page}, siehe `),
          reference("page", page.hidden),
          text(" und "),
          reference("task", team.task),
          text(" und "),
          text("Geheimwort", hiddenPath),
        ],
      },
      { type: "image", attrs: { id: block(2), file: file.image } },
      { type: "file", attrs: { id: block(3), file: file.notes } },
      { type: "file", attrs: { id: block(4), file: file.plan } },
      { type: "file", attrs: { id: block(5), file: file.pending } },
    ],
    [
      { kind: "page", id: page.hidden },
      { kind: "task", id: team.task },
      { kind: "file", id: file.image },
      { kind: "file", id: file.notes },
      { kind: "file", id: file.plan },
      { kind: "file", id: file.pending },
    ],
  );
  page.below = await newPage("Notenblatt", [], [], page.shown);

  const element = (id: string, more: object) =>
    ({
      ...{ id, x: 0, y: 0, width: 90, height: 40, ...more },
    }) as unknown as BoardElement;
  const drawn = await duplicateBoard(member, {
    status: "prepared",
    workspaceId: ws.own,
    target: { kind: "personal", id: at.area },
    name: "Zitherbrett",
    look: lookOf(DEFAULT_APP_STATE),
    copies: [],
    symbol: null,
    board: BoardDocument.create([
      element("bild", { type: "image", customData: { file: file.image } }),
      element("wort", {
        type: "text",
        text: inside.board,
        originalText: inside.board,
        fontSize: 20,
        link: hiddenPath,
      }),
    ]),
  });
  if (drawn.status !== "created") throw new Error(drawn.status);
  board = drawn.board.id;

  const own = await newTask(at.project, {
    title: "Saiten kaufen",
    description: `Wie auf [Geheimwort](${hiddenPath}), **${inside.task}**`,
    deadline: { date: "2031-02-03" },
  });
  task.own = own.id;
  await addComment(member, task.own, inside.comment);
  expect(await attachFile(member, task.own, file.plan)).toMatchObject({
    status: "attached",
  });
  const version = Number(
    sql(`SELECT version FROM app.task WHERE id = '${team.task}'`),
  );
  expect(
    await addTaskToProject(member, team.task, at.project, version),
  ).toMatchObject({ status: "ok" });
  await settled();
  inspection = await open();
});

afterAll(() => {
  vi.unstubAllEnvs();
  tearDown();
  admin(`DELETE FROM app.auth_user WHERE id = '${partner.accountId}';`);
  rmSync(storage, { recursive: true, force: true });
});

/** Every operation that reads, with the entries it leaves. */
const reading: [
  string,
  (who: Actor, id: string) => Promise<unknown>,
  () => string,
  /** Which of the contents it shows. */
  (keyof typeof inside)?,
][] = [
  ["the area", (who, id) => getInspectedArea(who, id), () => `area ${at.area}`],
  [
    "its files",
    (who, id) =>
      listInspectedFiles(who, id, { kind: "area", id: at.area }, everything),
    () => `area ${at.area}`,
  ],
  [
    "a project",
    (who, id) => getInspectedProject(who, id, at.project),
    () => `project ${at.project}`,
  ],
  [
    "the tasks of a project",
    (who, id) => listInspectedTasks(who, id, at.project, everything),
    () => `project ${at.project}`,
  ],
  [
    "the files of a project",
    (who, id) =>
      listInspectedFiles(
        who,
        id,
        { kind: "project", id: at.project },
        everything,
      ),
    () => `project ${at.project}`,
  ],
  [
    "a page",
    (who, id) => getInspectedPage(who, id, page.shown),
    () => `page ${page.shown}`,
    "page",
  ],
  [
    "a task",
    (who, id) => getInspectedTask(who, id, task.own),
    () => `task ${task.own}`,
    "task",
  ],
  [
    "the comments of a task",
    (who, id) =>
      listInspectedComments(who, id, task.own, {
        ...everything,
        descending: false,
      }),
    () => `task ${task.own}`,
    "comment",
  ],
  [
    "a board",
    (who, id) => getInspectedBoard(who, id, board),
    () => `board ${board}`,
    "board",
  ],
  [
    "a file",
    (who, id) => getInspectedFile(who, id, file.notes),
    () => `file ${file.notes}`,
    "notes",
  ],
];

describe("reading", () => {
  it.each(reading)("notes %s, once within minutes", async (_, read, entry) => {
    const first = await noted(() => read(owner, inspection));
    expect(first.value).not.toBeNull();
    expect(first.opened).toEqual([entry()]);
    const count = entries("object_opened").length;
    expect(await read(owner, inspection)).toEqual(first.value);
    expect(entries("object_opened")).toHaveLength(count);
  });

  it.each(reading)(
    "shows of %s no content of anything beside it",
    async (_, read, __, own) => {
      const shown = JSON.stringify(await read(owner, inspection));
      expect(
        Object.entries(inside).flatMap(([name, text]) =>
          shown.includes(text) ? [name] : [],
        ),
      ).toEqual(own ? [own] : []);
    },
  );

  it.each(reading)("gives %s to nobody else", async (_, read) => {
    forget();
    const count = entries("object_opened").length;
    for (const who of [partner, member, actor("admin"), ownerToken]) {
      expect(await read(who, inspection)).toBeNull();
    }
    expect(await read(owner, randomUUID())).toBeNull();
    expect(await read(owner, "x")).toBeNull();
    expect(entries("object_opened")).toHaveLength(count);
  });

  it("shows what lies in the area, and of a project only its own tasks", async () => {
    expect(await getInspectedArea(owner, inspection)).toEqual({
      id: at.area,
      workspaceId: ws.own,
      member: { id: ids.member, name: "Konto member" },
      projects: [{ id: at.project, name: "Zitherbau" }],
      bases: [],
      pages: expect.arrayContaining([
        { id: page.shown, parentId: null, title: "Zitherprobe" },
        { id: page.below, parentId: page.shown, title: "Notenblatt" },
      ]),
      boards: [{ id: board, name: "Zitherbrett" }],
    });
    const names = async (kind: "area" | "project", id: string) =>
      (await listInspectedFiles(
        owner,
        inspection,
        { kind, id },
        everything,
      ))!.items.map(({ name }) => name);
    expect(await names("area", at.area)).toEqual(["Noten.txt", "Zither.png"]);
    expect(await names("project", at.project)).toEqual(["Plan.txt"]);

    expect(
      await getInspectedProject(owner, inspection, at.project),
    ).toMatchObject({
      project: { id: at.project, name: "Zitherbau" },
      pages: [],
      boards: [],
    });
    const tasks = await listInspectedTasks(
      owner,
      inspection,
      at.project,
      everything,
    );
    expect(tasks).toMatchObject({
      items: [
        {
          id: task.own,
          title: "Saiten kaufen",
          statusCategory: "open",
          deadline: { date: "2031-02-03" },
        },
      ],
      next: null,
    });
    // It is the team's, whether or not the own project shows it.
    expect(await getInspectedTask(owner, inspection, team.task)).toBeNull();
  });

  it("shows a page as it is rendered, and leads on only over the log", async () => {
    const { value: shown, opened } = await noted(() =>
      getInspectedPage(owner, inspection, page.shown),
    );
    expect(opened).toEqual([`page ${page.shown}`]);
    expect(shown).toMatchObject({
      page: { title: "Zitherprobe", hasChildren: true, ancestors: [] },
      place: { kind: "area", id: at.area },
      body: { status: "ok" },
    });
    const { html } = shown!.body as { html: string };
    expect(html).toContain(`${inside.page}, siehe`);
    expect(html).toContain(
      `href="${inspectionPath(ws.own, inspection, { kind: "page", id: page.hidden })}"`,
    );
    expect(html).toContain("Geheimseite");
    expect(html).toContain(
      `href="${taskPath(ws.own, team.project, team.task)}"`,
    );
    for (const id of [file.image, file.notes]) {
      expect(html).toContain(`"${inspectedFileContentPath(inspection, id)}"`);
    }
    // Only who uploaded it knows of it yet. The file of the project is opened from there.
    expect(html).toContain("Keine Berechtigung");
    expect(html).not.toContain(file.pending);
    expect(html).not.toContain("/api/v1/");
  });

  it("shows a board, a task and a file like to somebody who may only view", async () => {
    const drawn = await getInspectedBoard(owner, inspection, board);
    expect(drawn).toMatchObject({ id: board, name: "Zitherbrett" });
    expect(drawn!.svg).toContain(inside.board);
    expect(drawn!.svg).toContain(
      `href="${inspectedFileContentPath(inspection, file.image)}"`,
    );

    const found = await getInspectedTask(owner, inspection, task.own);
    expect(found).toMatchObject({
      projectId: at.project,
      task: {
        title: "Saiten kaufen",
        description: expect.stringContaining(`**${inside.task}**`),
        attachments: [{ file: file.plan, name: "Plan.txt" }],
        // Who worked when needs a right that nobody has here.
        createdAt: null,
        createdBy: null,
      },
    });
    // Only those whom the task names, not everybody in its project.
    expect(found!.people).toEqual([]);
    expect(
      await listInspectedComments(owner, inspection, task.own, {
        ...everything,
        descending: false,
      }),
    ).toMatchObject({ items: [{ body: inside.comment }], mentions: {} });
    expect(await getInspectedFile(owner, inspection, file.plan)).toMatchObject({
      file: { name: "Plan.txt", addedAt: null },
      preview: { text: inside.plan, isCut: false },
    });
  });

  it("finds nothing that lies elsewhere, in the trash or is still being scanned", async () => {
    forget();
    const count = entries("object_opened").length;
    expect(await getInspectedPage(owner, inspection, team.page)).toBeNull();
    expect(
      await getInspectedProject(owner, inspection, team.project),
    ).toBeNull();
    expect(
      await getInspectedProject(owner, inspection, at.ownersProject),
    ).toBeNull();
    expect(await getInspectedProject(owner, inspection, at.area)).toBeNull();
    expect(await getInspectedFile(owner, inspection, team.file)).toBeNull();
    expect(await getInspectedFile(owner, inspection, file.trashed)).toBeNull();
    expect(await getInspectedBoard(owner, inspection, page.shown)).toBeNull();
    expect(entries("object_opened")).toHaveLength(count);
    expect(await getInspectedFile(owner, inspection, file.pending)).toBeNull();
  });
});

describe("the route for files", () => {
  const load = (
    fileId: string,
    {
      who = owner as Actor | null,
      id = inspection,
      query = "",
      headers = {},
      method = "GET",
    } = {},
  ) =>
    GET(
      new Request(
        `${INSTANCE}${inspectedFileContentPath(id, fileId)}${query}`,
        {
          method,
          headers: { ...headers, ...(who && { "x-account": who.accountId }) },
        },
      ),
      { params: Promise.resolve({ inspectionId: id, fileId }) },
    );

  it("delivers a file as something nobody trusts and nobody keeps", async () => {
    const { value: response, opened } = await noted(() => load(file.image));
    expect(opened).toEqual([`file ${file.image}`]);
    expect(response.status).toBe(200);
    expect(Buffer.from(await response.arrayBuffer())).toEqual(PNG);
    expect(Object.fromEntries(response.headers)).toMatchObject({
      "cache-control": "private, no-store",
      "content-type": "image/png",
      "content-disposition": expect.stringMatching(
        /^attachment; .*Zither\.png/,
      ),
      "content-security-policy": expect.stringContaining("sandbox"),
      "x-content-type-options": "nosniff",
    });
    expect(response.headers.get("location")).toBeNull();

    const inline = await load(file.image, { query: "?disposition=inline" });
    expect(inline.headers.get("content-disposition")).toMatch(/^inline/);
    await inline.arrayBuffer();
    const text = await load(file.plan, { query: "?disposition=inline" });
    expect(text.headers.get("content-disposition")).toMatch(/^attachment/);
    await text.arrayBuffer();
    const part = await load(file.plan, { headers: { range: "bytes=0-5" } });
    expect([part.status, await part.text()]).toEqual([
      206,
      inside.plan.slice(0, 6),
    ]);
  });

  it("asks for a session, an open inspection of the same account and a file in the area", async () => {
    forget();
    const count = entries("object_opened").length;
    expect((await load(file.image, { who: null })).status).toBe(401);
    const refused = [
      load(file.image, { who: partner }),
      load(file.image, { who: member }),
      load(file.image, { id: randomUUID() }),
      load(file.trashed),
      load(team.file),
      load(randomUUID()),
      load("x"),
    ];
    for (const response of await Promise.all(refused)) {
      expect(response.status).toBe(404);
      expect(response.headers.get("cache-control")).toBe("private, no-store");
      expect(await response.json()).toEqual({ error: "not_found" });
    }
    expect(entries("object_opened")).toHaveLength(count);
    // Its content is missing, which is no error of the app.
    rmSync(
      join(
        storage,
        sql(
          `SELECT storage_key FROM app.file_version WHERE file_id = '${file.pending}'`,
        ),
      ),
      { force: true },
    );
    expect((await load(file.pending)).status).toBe(404);
  });

  it("is closed in the running app without a session, also for a token", async () => {
    const path = inspectedFileContentPath(inspection, file.image);
    for (const headers of [
      {},
      { Authorization: `Bearer ${tokens.owner.token}` },
    ] as Record<string, string>[]) {
      const response = await fetch(new URL(path, baseUrl), {
        headers,
        redirect: "manual",
      });
      expect(response.status).toBe(401);
    }
  });
});

/**
 * Everything of the area that copying could touch, the changes others follow included. Only the worker
 * scans again whenever it likes.
 */
const ofArea = () => {
  const places = `SELECT id FROM app.place WHERE '${at.area}' IN (id, area_id)`;
  const pages = `SELECT id FROM app.page WHERE place_id IN (${places})`;
  const boards = `SELECT id FROM app.board WHERE place_id IN (${places})`;
  const files = `SELECT id FROM app.file WHERE place_id IN (${places})`;
  const tasks = `SELECT task_id FROM app.task_project WHERE project_id IN (${places})`;
  return sql(
    [
      ["page", `id IN (${pages})`],
      ["page_head", `page_id IN (${pages})`],
      ["page_change", `page_id IN (${pages})`],
      ["page_version", `page_id IN (${pages})`],
      ["page_reference", `target_page_id IN (${pages})`],
      ["task_reference", `target_page_id IN (${pages})`],
      ["page_file_usage", `file_id IN (${files})`],
      ["board", `id IN (${boards})`],
      ["board_head", `board_id IN (${boards})`],
      ["board_change", `board_id IN (${boards})`],
      ["board_version", `board_id IN (${boards})`],
      ["file", `id IN (${files})`],
      ["file_version", `file_id IN (${files})`],
      ["task", `id IN (${tasks})`],
      ["task_project", `task_id IN (${tasks})`],
      ["task_history", `task_id IN (${tasks})`],
      ["task_comment", `task_id IN (${tasks})`],
      ["task_attachment", `task_id IN (${tasks})`],
      ["change", `project_id IN (${places})`],
    ]
      .map(
        ([table, where]) =>
          `SELECT '${table} ' || count(*) || ' ' || COALESCE(md5(string_agg(r, ',' ORDER BY r)), '') FROM (SELECT (to_jsonb(x) - 'scan_tried_at')::text AS r FROM app.${table} x WHERE ${where}) r`,
      )
      .join(" UNION ALL "),
  );
};
/** What there is in the places of the team, and what waits to become a file. */
const ofTeam = () =>
  sql(`SELECT (SELECT count(*) FROM app.page WHERE place_id IN (p.a, p.b)) || ' '
    || (SELECT count(*) FROM app.board WHERE place_id IN (p.a, p.b)) || ' '
    || (SELECT count(*) FROM app.file WHERE place_id IN (p.a, p.b)) || ' '
    || (SELECT count(*) FROM app.task_project WHERE project_id IN (p.a, p.b)) || ' '
    || (SELECT count(*) FROM app.file_upload WHERE workspace_id = '${ws.own}')
  FROM (SELECT '${team.project}'::uuid AS a, '${team.teamspace}'::uuid AS b) p`);

describe("copying", () => {
  const teamspace: CopyTarget = { kind: "teamspace", id: team.teamspace };
  const project: CopyTarget = { kind: "project", id: team.project };
  const contentOf = async (fileId: string) => {
    const download = await getDownload(owner, fileId);
    if (download.status !== "ok") throw new Error(download.status);
    const parts = await (await download.file.open()).toArray();
    return Buffer.concat(parts as Buffer[]);
  };
  /** Copies, and makes sure that the area is as before once the worker has seen the copy. */
  const copied = async (copy: () => ReturnType<typeof copyInspectedPage>) => {
    const before = ofArea();
    const result = await noted(copy);
    if (result.value.status !== "copied") throw new Error(result.value.status);
    await settled();
    expect(ofArea()).toBe(before);
    return { ...result, ...result.value };
  };

  it("takes a page along with its files, and nothing that tells of the area", async () => {
    const { id, omitted, ...log } = await copied(() =>
      copyInspectedPage(owner, inspection, page.shown, teamspace),
    );
    expect(omitted.toSorted()).toEqual(["files", "links", "subpages"]);
    expect(log.opened).toEqual([
      `page ${page.shown}`,
      `file ${file.image}`,
      `file ${file.notes}`,
      `file ${file.plan}`,
      `file ${file.pending}`,
    ]);
    expect(log.copied).toEqual([
      `page ${page.shown}`,
      `file ${file.image}`,
      `file ${file.notes}`,
      `file ${file.plan}`,
    ]);
    expect(
      sql(
        `SELECT title || ' ' || created_by || ' ' || place_id FROM app.page WHERE id = '${id}'`,
      ),
    ).toBe(`Zitherprobe ${ids.owner} ${team.teamspace}`);

    const content = await readPageContent(owner, id, "json");
    const json = new TextDecoder().decode(content!.body);
    expect(json).toContain(`${inside.page}, siehe `);
    expect(json).toContain(team.task);
    for (const secret of [
      ...Object.values(at),
      ...Object.values(page),
      ...Object.values(file),
      "Geheim",
    ]) {
      expect(json).not.toContain(secret);
    }
    const shown = (
      JSON.parse(json) as { content: { attrs: { file?: string } }[] }
    ).content.flatMap(({ attrs }) => attrs.file ?? []);
    expect(shown).toHaveLength(3);
    expect(await Promise.all(shown.map(contentOf))).toEqual([
      PNG,
      Buffer.from(inside.notes),
      Buffer.from(inside.plan),
    ]);
    expect(
      sql(
        `SELECT string_agg(name || ' ' || created_by || ' ' || (teamspace_id = '${team.teamspace}'), ',' ORDER BY name) FROM app.file WHERE id IN ('${shown.join("','")}')`,
      ),
    ).toBe(
      ["Noten.txt", "Plan.txt", "Zither.png"]
        .map((name) => `${name} ${ids.owner} true`)
        .join(","),
    );
    // A colleague in the teamspace reads all of it.
    const seen = await readPageContent(actor("colleague"), id, "markdown");
    expect(new TextDecoder().decode(seen!.body)).toContain("Noten.txt");
  });

  it("takes a board along with its images", async () => {
    const { id, omitted, ...log } = await copied(() =>
      copyInspectedBoard(owner, inspection, board, project),
    );
    expect(omitted).toEqual(["links"]);
    expect(log.opened).toEqual([`board ${board}`, `file ${file.image}`]);
    expect(log.copied).toEqual([`board ${board}`, `file ${file.image}`]);
    const copy = await openBoard(owner, id);
    expect(copy!.elements).toHaveLength(2);
    const image = copy!.elements.flatMap((it) => fileOf(it) ?? []);
    expect(image).not.toContain(file.image);
    expect(await contentOf(image[0]!)).toEqual(PNG);
    expect(JSON.stringify(copy!.elements)).not.toContain(page.hidden);
  });

  it("takes a file and a task", async () => {
    const taken = await copied(() =>
      copyInspectedFile(owner, inspection, file.plan, project),
    );
    expect(taken.omitted).toEqual([]);
    expect(taken.opened).toEqual([`file ${file.plan}`]);
    expect(taken.copied).toEqual([`file ${file.plan}`]);
    expect((await contentOf(taken.id)).toString()).toBe(inside.plan);

    const made = await copied(() =>
      copyInspectedTask(owner, inspection, task.own, team.project),
    );
    expect(made.omitted).toEqual(["links", "comments", "attachments"]);
    expect(made.opened).toEqual([`task ${task.own}`]);
    expect(made.copied).toEqual([`task ${task.own}`]);
    expect(await getTask(owner, made.id)).toMatchObject({
      title: "Saiten kaufen",
      description: `Wie auf (Link nicht übernommen), **${inside.task}**`,
      deadline: { date: "2031-02-03" },
      statusCategory: "open",
      createdBy: ids.owner,
      projects: [{ id: team.project }],
      hiddenProjects: 0,
      attachments: [],
    });
  });

  it("tells the member that something was copied, and not where to", async () => {
    const log = await listInspectionLog(member, ws.own, {
      mine: true,
      inspectionId: inspection,
      limit: 100,
      after: null,
    });
    const copies = log!.items.filter(({ kind }) => kind === "copied");
    expect(copies.length).toBe(8);
    expect(copies.every(({ target }) => target === null)).toBe(true);
    expect(JSON.stringify(log)).not.toContain(team.teamspace);
  });

  it("writes nothing into a personal area, elsewhere or without the right", async () => {
    forget();
    const before = [ofArea(), ofTeam(), entries("object_opened").length];
    const copy = (target: { kind: string; id: string }, who = owner) =>
      copyInspectedPage(who, inspection, page.shown, target as CopyTarget);
    const forbidden = { status: "place_forbidden" };
    const unknown = { status: "place_not_found" };
    expect(await copy({ kind: "project", id: at.ownersProject })).toEqual(
      forbidden,
    );
    expect(
      await copy({
        kind: "personal",
        id: sql(
          `SELECT id FROM app.personal WHERE owner_id = '${ids.owner}' AND workspace_id = '${ws.own}'`,
        ),
      }),
    ).toEqual(forbidden);
    for (const target of [
      { kind: "project", id: at.project },
      { kind: "personal", id: at.area },
      { kind: "teamspace", id: team.project },
      { kind: "teamspace", id: randomUUID() },
      { kind: "teamspace", id: "x" },
    ]) {
      expect(await copy(target), JSON.stringify(target)).toEqual(unknown);
    }
    admin(
      `UPDATE app.teamspace SET archived_at = now() WHERE id = '${team.teamspace}';`,
    );
    expect(await copy(teamspace)).toEqual({ status: "place_archived" });
    admin(
      `UPDATE app.teamspace SET archived_at = NULL WHERE id = '${team.teamspace}';`,
    );
    for (const who of [partner, member, ownerToken]) {
      expect(await copy(teamspace, who)).toEqual({ status: "not_open" });
    }
    expect(
      await copyInspectedFile(owner, inspection, file.trashed, project),
    ).toEqual({ status: "not_open" });
    expect(
      await copyInspectedTask(owner, inspection, team.task, team.project),
    ).toEqual({ status: "not_open" });
    expect([ofArea(), ofTeam(), entries("object_opened").length]).toEqual(
      before,
    );
  });

  it("writes nothing when the inspection ends or a file is lost on the way", async () => {
    const key = sql(
      `SELECT storage_key FROM app.file_version WHERE file_id = '${file.plan}'`,
    );
    const teamBefore = ofTeam();
    const lost = `${key.slice(0, -1)}${key.endsWith("0") ? "1" : "0"}`;
    const store = (value: string) =>
      admin(
        `ALTER TABLE app.file_version DISABLE TRIGGER USER; UPDATE app.file_version SET storage_key = '${value}' WHERE file_id = '${file.plan}'; ALTER TABLE app.file_version ENABLE TRIGGER USER;`,
      );
    store(lost);
    const count = entries("copied").length;
    expect(
      await copyInspectedPage(owner, inspection, page.shown, teamspace),
    ).toEqual({ status: "storage_failed" });
    store(key);
    expect(ofTeam()).toBe(teamBefore);

    // An entry that is too old counts as little as an inspection that is over.
    const started = await open(partner);
    const slow = vi
      .spyOn(
        await import("@/lib/storage").then((it) => it.getStorage()),
        "write",
      )
      .mockImplementationOnce(async (...input) => {
        await endInspection(partner, started);
        slow.mockRestore();
        const { getStorage } = await import("@/lib/storage");
        return getStorage().write(...input);
      });
    expect(
      await copyInspectedFile(partner, started, file.plan, project),
    ).toEqual({ status: "not_open" });
    expect(entries("copied", started)).toEqual([]);
    expect(entries("copied")).toHaveLength(count);
    expect(ofTeam()).toBe(teamBefore);
  });
});

describe("an inspection that is over", () => {
  it("gives nothing, whether it was ended or has run out", async () => {
    const everyone = async (id: string) => {
      for (const [name, read] of reading) {
        expect(await read(owner, id), name).toBeNull();
      }
      const response = await GET(
        new Request(`${INSTANCE}${inspectedFileContentPath(id, file.image)}`, {
          headers: { "x-account": ids.owner },
        }),
        {
          params: Promise.resolve({ inspectionId: id, fileId: file.image }),
        },
      );
      expect(response.status).toBe(404);
      expect(
        await copyInspectedTask(owner, id, task.own, team.project),
      ).toEqual({ status: "not_open" });
    };
    // Right after something was read, whose entry is still fresh.
    await getInspectedPage(owner, inspection, page.shown);
    await endInspection(owner, inspection);
    await everyone(inspection);

    const second = await open();
    expect(await getInspectedPage(owner, second, page.shown)).not.toBeNull();
    admin(
      `UPDATE app.inspection SET ends_at = now() - interval '1 second' WHERE id = '${second}';`,
    );
    await everyone(second);
    // Nothing is left of the right in a transaction of its own either.
    expect(
      acting(
        "owner",
        `SELECT 'seen ' || count(*) FROM app.page WHERE place_id = '${at.area}';`,
      ),
    ).toBe("seen 0");
  });
});
