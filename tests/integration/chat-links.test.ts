import { randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { Actor } from "@/lib/auth/actor";
import {
  basePath,
  boardPath,
  chatMessagePath,
  chatThreadPath,
  fileContentPath,
  pagePath,
  taskPath,
} from "@/lib/auth/routes";
import { createBase } from "@/lib/bases";
import { createBoard } from "@/lib/boards";
import {
  changeChatMessage,
  createChatChannel,
  createTaskFromChatMessage,
  deleteChatChannel,
  deleteChatMessage,
  getChatMessage,
  getChatThread,
  inviteToChatChannel,
  leaveChatChannel,
  listChatBacklinks,
  listChatMessageChanges,
  listChatThreads,
  purgeChatChannels,
  readChatLinkTargets,
  switchPlaceChat,
  writeChatMessage,
  writeChatReply,
  type ChatBacklinkCursor,
  type ChatChannelKind,
  type ChatLinkKind,
} from "@/lib/chat";
import { CHAT_LINKS_MAX } from "@/lib/chat/rules";
import { listMentionable } from "@/lib/notifications";
import { changePage, createPage } from "@/lib/pages";
import { changeProject } from "@/lib/projects";
import { changeTask, createTask, deleteTask, getTask } from "@/lib/tasks";
import { createApiTokenValue } from "@/lib/tokens/token";
import { baseUrl, databaseSession, psql, psqlSession } from "./stack";

// What messages name, whom they mention and the tasks that are made from them: the operations against
// the runtime role through psql-db.ts. Accounts, workspaces and projects are created and removed with SQL.
vi.mock("@/lib/db", async () => import("./psql-db"));

const run = randomBytes(4).toString("hex");
const names = [
  "owner",
  "anna", // edits in both projects
  "ben", // edits in the open one
  "cara", // only sees the open one
  "guest",
  "locked",
  "outsider", // owner of the other workspace
] as const;
type Name = (typeof names)[number];
const ids = Object.fromEntries(names.map((n) => [n, randomUUID()])) as Record<
  Name,
  string
>;
const ws = { own: randomUUID(), other: randomUUID() };
const project = { open: randomUUID(), hidden: randomUUID(), far: randomUUID() };
const token = { id: randomUUID(), ...createApiTokenValue() };

const list = (values: string[]) => values.map((v) => `'${v}'`).join(",");
const sql = (text: string) => psql("postgres", text);
const admin = (text: string) =>
  expect(psqlSession("postgres", text), text).not.toContain("ERROR");
const role = (key: string) =>
  `(SELECT id FROM app.role WHERE workspace_id IS NULL AND key = '${key}')`;
const as = (n: Name): Actor => ({ accountId: ids[n] });
const agent: Actor = { accountId: ids.anna, tokenId: token.id };
const person = (n: Name) => ({ id: ids[n], name: n });
const mention = (n: Name) => `[@${n}](qatlas-one:account/${ids[n]})`;

/** A statement of the runtime role for the actor. */
const acting = ({ accountId, tokenId = "" }: Actor, statement: string) =>
  psqlSession(
    "buketz_app",
    `BEGIN;
SELECT set_config('buketz.acting_account', '${accountId}', true), set_config('buketz.acting_token', '${tokenId}', true) \\g /dev/null
${statement};
COMMIT;`,
  );

async function filled(n: Name, kind: ChatChannelKind, others: Name[] = []) {
  const result = await createChatChannel(as(n), ws.own, {
    name: `Runde ${run}`,
    kind,
  });
  if (result.status !== "created") throw new Error(result.status);
  for (const other of others) {
    await inviteToChatChannel(as(n), ws.own, result.channel.id, ids[other]);
  }
  return result.channel.id;
}
async function written(
  n: Name,
  channel: string,
  body: string,
  thread?: string,
) {
  const message = { id: randomUUID(), body };
  const result = thread
    ? await writeChatReply(as(n), ws.own, channel, thread, message)
    : await writeChatMessage(as(n), ws.own, channel, message);
  if (result.status !== "created") throw new Error(result.status);
  return result.message;
}
const change = (
  n: Name,
  channel: string,
  id: string,
  body: string,
  version = 1,
) => changeChatMessage(as(n), ws.own, channel, id, { version, body });
const message = async (n: Name, channel: string, id: string) =>
  (await getChatMessage(as(n), ws.own, channel, id))!;
const linksOf = async (n: Name, channel: string, id: string) =>
  (await message(n, channel, id)).links.map(({ kind, id }) => `${kind} ${id}`);
const make = (
  n: Name | Actor,
  channel: string,
  id: string,
  at: string = project.open,
) =>
  createTaskFromChatMessage(
    typeof n === "string" ? as(n) : n,
    ws.own,
    channel,
    id,
    at,
  );
async function made(...args: Parameters<typeof make>) {
  const result = await make(...args);
  if (result.status !== "created") throw new Error(result.status);
  return result;
}
async function task(title: string, at = project.open, n: Name = "anna") {
  const result = await createTask(as(n), at, { title });
  if (result.status !== "created") throw new Error(result.status);
  return result.task;
}
const taskAt = (id: string, at = project.open, workspace = ws.own) =>
  taskPath(workspace, at, id);
const look = async (n: Name, ...targets: [ChatLinkKind, string][]) =>
  (await readChatLinkTargets(
    as(n),
    ws.own,
    targets.map(([kind, id]) => ({ kind, id })),
  ))!;
const namedAt = async (n: Name, kind: "task" | "page", id: string) =>
  (await listChatBacklinks(as(n), kind, id, { limit: 100, after: null }))!;
const state = async (n: Name, channel: string, thread: string) => {
  const { readPosition, unread } = (await getChatThread(
    as(n),
    ws.own,
    channel,
    thread,
  ))!;
  return [readPosition, unread];
};
const tasksIn = (at: string) =>
  Number(
    sql(`SELECT count(*) FROM app.task_project WHERE project_id = '${at}'`),
  );
const NOT_FOUND = { status: "not_found" };

beforeAll(() => {
  vi.stubEnv("PUBLIC_URL", new URL(baseUrl).origin);
  vi.stubEnv("BETTER_AUTH_SECRET", "x".repeat(32));
  const member = (workspace: string, n: Name, key: string) =>
    `('${workspace}', '${ids[n]}', ${role(key)})`;
  const inside = (n: Name, at: string, key: string, workspace = ws.own) =>
    `('${at}', '${workspace}', 'project', '${ids[n]}', ${role(key)})`;
  admin(`INSERT INTO app.auth_user (id, name, email, email_verified, two_factor_enabled) VALUES
  ${names.map((n) => `('${ids[n]}', '${n}', '${n}-chatlinks-${run}@qatlas-one.test', true, true)`).join(",")};
INSERT INTO app.auth_two_factor (secret, backup_codes, user_id, verified) VALUES
  ${names.map((n) => `('x', 'x', '${ids[n]}', true)`).join(",")};
INSERT INTO app.workspace (id, name) VALUES ('${ws.own}', 'ChatLinks 1 ${run}'), ('${ws.other}', 'ChatLinks 2 ${run}');
INSERT INTO app.workspace_member (workspace_id, user_id, role_id) VALUES
  ${[
    member(ws.own, "owner", "owner"),
    ...(["anna", "ben", "cara", "locked"] as const).map((n) =>
      member(ws.own, n, "member"),
    ),
    member(ws.own, "guest", "guest"),
    member(ws.other, "anna", "member"),
    member(ws.other, "outsider", "owner"),
  ].join(",")};
UPDATE app.auth_user SET locked_at = now() WHERE id = '${ids.locked}';
INSERT INTO app.project (id, workspace_id, name) VALUES
  ('${project.open}', '${ws.own}', 'Offen'), ('${project.hidden}', '${ws.own}', 'Verborgen'), ('${project.far}', '${ws.other}', 'Fern');
INSERT INTO app.place_member (place_id, workspace_id, kind, user_id, role_id) VALUES
  ${[
    inside("anna", project.open, "project_manager"),
    inside("ben", project.open, "project_editor"),
    inside("cara", project.open, "project_viewer"),
    inside("anna", project.hidden, "project_manager"),
    inside("anna", project.far, "project_manager", ws.other),
  ].join(",")};
INSERT INTO app.api_token (id, user_id, name, token_hash, prefix)
  VALUES ('${token.id}', '${ids.anna}', 'chatlinks ${run}', '${token.hash}', '${token.displayPrefix}');`);
});

afterAll(() => {
  vi.unstubAllEnvs();
  admin(`DELETE FROM app.workspace WHERE id IN (${list(Object.values(ws))});
DELETE FROM app.auth_user WHERE id IN (${list(Object.values(ids))});`);
});

describe("what a message names", () => {
  it("follows its text and is told as each reader sees it", async () => {
    const channel = await filled("anna", "open", ["ben", "cara"]);
    const seen = await task("Sichtbar");
    const hidden = await task("Geheimer Titel", project.hidden);
    const place = { kind: "project" as const, id: project.open };
    const page = await createPage(as("anna"), place, { title: "Seite" });
    const board = await createBoard(as("anna"), place, { name: "Tafel" });
    const base = await createBase(as("anna"), ws.own, { name: "Lager" });
    if (page.status !== "created" || board.status !== "created") {
      throw new Error("not created");
    }
    if (base.status !== "created") throw new Error(base.status);
    const gone = randomUUID();
    const { id } = await written(
      "anna",
      channel,
      [
        `${baseUrl.replace(/\/$/, "")}${taskAt(seen.id)}`,
        `[x](${taskAt(hidden.id, project.hidden)})`,
        `[x](${pagePath(ws.own, place, page.page.id)})`,
        `[x](${boardPath(ws.own, place, board.board.id)})`,
        `[x](${basePath(ws.own, base.base.id)})`,
        `[x](${fileContentPath(gone)})`,
      ].join("\n"),
    );
    const all = [
      `task ${seen.id}`,
      `task ${hidden.id}`,
      `page ${page.page.id}`,
      `board ${board.board.id}`,
      `base ${base.base.id}`,
      `file ${gone}`,
    ];
    for (const n of ["anna", "cara", "owner"] as const) {
      expect(await linksOf(n, channel, id)).toEqual(all);
    }
    const targets = all.map((it) => it.split(" ") as [ChatLinkKind, string]);
    const closed = ([kind, id]: [ChatLinkKind, string]) => ({
      kind,
      id,
      access: false,
    });
    const forAnna = await look("anna", ...targets);
    expect(forAnna).toMatchObject([
      {
        access: true,
        title: "Sichtbar",
        shortId: seen.shortId,
        href: taskAt(seen.id),
        place: "Offen",
        status: { name: expect.any(String), mark: "open" },
      },
      { access: true, title: "Geheimer Titel", shortId: hidden.shortId },
      { access: true, title: "Seite", shortId: null, status: null },
      { access: true, title: "Tafel", picture: expect.any(String) },
      { access: true, title: "Lager" },
      closed(targets[5]!),
    ]);
    // Hidden and never there are the same, and so is all of it for a guest.
    const forCara = await look("cara", ...targets);
    expect(forCara.map(({ access }) => access)).toEqual([
      true,
      false,
      true,
      true,
      false,
      false,
    ]);
    expect(forCara[1]).toEqual(closed(targets[1]!));
    expect(await look("guest", ...targets)).toEqual(targets.map(closed));

    // Another title and status, and then the trash.
    const done = sql(
      `SELECT id FROM app.task_status WHERE workspace_id = '${ws.own}' AND category = 'done' ORDER BY position LIMIT 1`,
    );
    const changed = await changeTask(as("anna"), seen.id, {
      version: seen.version,
      title: "Umbenannt",
      status: done,
    });
    if (changed.status !== "changed") throw new Error(changed.status);
    await changePage(as("anna"), page.page.id, {
      version: page.page.version,
      title: "Neu",
    });
    const revision = (await message("cara", channel, id)).revision;
    expect(await look("cara", targets[0]!, targets[2]!)).toMatchObject([
      { title: "Umbenannt", status: { mark: "done" } },
      { title: "Neu" },
    ]);
    await deleteTask(as("anna"), seen.id, changed.task.version);
    expect(await look("cara", targets[0]!)).toEqual([closed(targets[0]!)]);
    expect((await message("cara", channel, id)).revision).toBe(revision);

    // It goes with the text.
    await change("anna", channel, id, `[x](${taskAt(hidden.id)})`);
    expect(await linksOf("cara", channel, id)).toEqual([`task ${hidden.id}`]);
    await deleteChatMessage(as("anna"), ws.own, channel, id, 2);
    expect(await linksOf("anna", channel, id)).toEqual([]);
    expect(
      sql(
        `SELECT count(*) FROM app.chat_message_link WHERE message_id = '${id}'`,
      ),
    ).toBe("0");
  });

  it("is a short id only for whoever sees the task, and nothing in another workspace", async () => {
    const channel = await filled("anna", "open", ["ben"]);
    const seen = await task("Mit Kennung");
    const hidden = await task("Geheim", project.hidden);
    const far = await task("Fern", project.far);
    const { id } = await written(
      "anna",
      channel,
      `${seen.shortId} und ${hidden.shortId}, ${far.shortId}, UTF-8, [x](${taskAt(far.id, project.far, ws.other)})`,
    );
    expect(await linksOf("anna", channel, id)).toEqual([
      `task ${seen.id}`,
      `task ${hidden.id}`,
    ]);
    // To the others the second one is text that leads nowhere.
    expect(await linksOf("ben", channel, id)).toEqual([`task ${seen.id}`]);
    expect(
      acting(
        as("ben"),
        `SELECT count(*) FROM app.chat_message_link WHERE message_id = '${id}'`,
      ),
    ).toBe("1");
    // Whoever does not see it cannot find out by writing it.
    const guess = await written("ben", channel, `Was ist ${hidden.shortId}?`);
    expect(await linksOf("anna", channel, guess.id)).toEqual([]);

    // With an address that claims this workspace it leads nowhere either.
    const claimed = await written("anna", channel, `[x](${taskAt(far.id)})`);
    expect(await linksOf("anna", channel, claimed.id)).toEqual([
      `task ${far.id}`,
    ]);
    expect(await look("anna", ["task", far.id])).toEqual([
      { kind: "task", id: far.id, access: false },
    ]);
    expect((await namedAt("anna", "task", far.id)).items).toEqual([]);
  });

  it("has an end", async () => {
    const channel = await filled("anna", "open");
    const all = Array.from({ length: CHAT_LINKS_MAX + 5 }, () => randomUUID());
    const { id, links } = await written(
      "anna",
      channel,
      [all[0]!, ...all].map((id) => `[x](${taskAt(id)})`).join(" "),
    );
    expect(links.map(({ id }) => id)).toEqual(all.slice(0, CHAT_LINKS_MAX));
    // Nobody writes past the function, and it is only for the own message.
    for (const statement of [
      "DELETE FROM app.chat_message_link",
      "DELETE FROM app.chat_message_mention",
      `UPDATE app.chat_message SET task_id = NULL`,
    ]) {
      expect(acting(as("anna"), statement)).toContain("permission denied");
    }
    expect(
      acting(
        as("ben"),
        `SELECT app.set_chat_links('${id}', '{}', '{}', '{}', '{}')`,
      ),
    ).toContain("may not change");
    expect(await readChatLinkTargets(agent, ws.own, [])).toBeNull();
    expect(await readChatLinkTargets(as("outsider"), ws.own, [])).toBeNull();
  });
});

describe("a mention", () => {
  const found = async (n: Name | Actor, channel: string, name?: string) =>
    (
      await listMentionable(
        typeof n === "string" ? as(n) : n,
        { kind: "chat_channel", id: channel },
        { name, limit: 100, after: null },
      )
    )?.items.map(({ name }) => name) ?? null;

  it("finds only those who may read the channel", async () => {
    const open = await filled("anna", "open", ["ben"]);
    const secret = await filled("anna", "private", ["ben", "guest"]);
    expect(await found("anna", open)).toEqual(["anna", "ben", "cara", "owner"]);
    expect(await found("ben", open, "AR")).toEqual(["cara"]);
    expect(await found("anna", open, "@qatlas-one.test")).toEqual([]);
    expect(await found("ben", secret)).toEqual(["anna", "ben", "guest"]);
    expect(await found("guest", open)).toBeNull();
    expect(await found("owner", secret)).toBeNull();
    expect(await found(agent, open)).toBeNull();
    // A guest does not learn who else there is.
    await inviteToChatChannel(as("anna"), ws.own, open, ids.guest);
    expect(await found("guest", open)).toEqual(["anna", "ben", "guest"]);
    expect(await found("anna", open)).toContain("guest");
  });

  it("makes those who may read it take part in the thread, and is nothing for others", async () => {
    const channel = await filled("anna", "private", ["ben", "guest"]);
    const first = await written(
      "anna",
      channel,
      `${mention("ben")} ${mention("cara")} ${mention("locked")} ${mention("anna")} \`${mention("guest")}\``,
    );
    expect(first.mentions).toEqual([person("ben")]);
    expect(first.thread).toBeNull();
    expect(await state("ben", channel, first.id)).toEqual([0, 0]);
    expect(await state("guest", channel, first.id)).toEqual([null, null]);
    const threads = async (n: Name) =>
      (await listChatThreads(as(n), ws.own, {
        limit: 100,
        after: null,
      }))!.items.map(({ id }) => id);
    expect(await threads("ben")).not.toContain(first.id);
    // Its author comes first, also without having replied.
    await written("anna", channel, "Eins", first.id);
    expect((await message("ben", channel, first.id)).thread!.people).toEqual([
      person("anna"),
      person("ben"),
    ]);
    expect(await state("ben", channel, first.id)).toEqual([0, 1]);
    expect(await threads("ben")).toContain(first.id);

    // From the reply on that mentions somebody, what was before counts as read.
    const second = await written(
      "ben",
      channel,
      `Zwei ${mention("guest")}`,
      first.id,
    );
    expect(second.mentions).toEqual([person("guest")]);
    await written("anna", channel, "Drei", first.id);
    expect(await state("guest", channel, first.id)).toEqual([1, 2]);

    // A mention that is taken out again is none, taking part stays.
    const changed = await change("ben", channel, second.id, "Zwei");
    expect(changed).toMatchObject({ message: { mentions: [] } });
    expect(await state("guest", channel, first.id)).toEqual([1, 2]);
    expect(
      sql(
        `SELECT count(*) FROM app.chat_message_mention WHERE channel_id = '${channel}'`,
      ),
    ).toBe("1");
    await deleteChatMessage(as("anna"), ws.own, channel, first.id, 1);
    expect((await message("ben", channel, first.id)).mentions).toEqual([]);
  });
});

describe("a task from a message", () => {
  it("has its text and both lead to each other, whoever wrote it", async () => {
    const channel = await filled("anna", "open", ["ben", "cara"]);
    const body = `**Bitte prüfen**, ${mention("cara")}\nBis morgen.`;
    const first = await written("anna", channel, body);
    const {
      taskId,
      projectId,
      message: after,
    } = await made("ben", channel, first.id);
    expect(projectId).toBe(project.open);
    expect(await getTask(as("cara"), taskId)).toMatchObject({
      title: "Bitte prüfen, @cara",
      description: `[Nachricht im Chat](${chatMessagePath(ws.own, channel, first.id)})\n\n**Bitte prüfen**, @cara\nBis morgen.`,
      projects: [{ id: project.open }],
    });
    expect(after).toEqual({
      ...first,
      seq: first.seq + 1,
      revision: first.revision + 1,
      links: [{ kind: "task", id: taskId, madeHere: true }],
    });
    // Whoever follows the channel hears of it.
    expect(
      await listChatMessageChanges(as("cara"), ws.own, channel, {
        after: first.seq,
        limit: 10,
      }),
    ).toMatchObject({ items: [{ id: first.id, body, editedAt: null }] });
    expect(await namedAt("cara", "task", taskId)).toMatchObject({
      items: [{ id: first.id, channel: { id: channel }, message: { body } }],
      next: null,
    });
    // It stays when the text changes, and is there once when that names it too.
    await change("anna", channel, first.id, `Anders [x](${taskAt(taskId)})`);
    expect((await message("cara", channel, first.id)).links).toEqual([
      { kind: "task", id: taskId, madeHere: true },
    ]);
    expect((await namedAt("cara", "task", taskId)).items).toHaveLength(1);

    const answer = await written("anna", channel, "Antwort", first.id);
    const second = await made("ben", channel, answer.id);
    expect(
      (await getTask(as("ben"), second.taskId, ["description"]))!.description,
    ).toContain(`(${chatThreadPath(ws.own, channel, first.id, answer.id)})`);

    // The task stays when the message goes, and nothing in the message tells of it.
    await deleteChatMessage(as("anna"), ws.own, channel, answer.id, 1);
    expect(await linksOf("ben", channel, answer.id)).toEqual([]);
    expect(await getTask(as("ben"), second.taskId, ["id"])).not.toBeNull();
    expect((await namedAt("ben", "task", second.taskId)).items).toEqual([]);
    // No text of a message in what is recorded.
    expect(
      sql(
        `SELECT count(*) FROM app.change c WHERE c.workspace_id = '${ws.own}' AND c::text LIKE '%Bitte prüfen%'`,
      ),
    ).toBe("0");
  });

  it("takes the rights in the project and being in the channel, without any effect otherwise", async () => {
    const channel = await filled("anna", "open", ["cara", "ben"]);
    const { id, seq } = await written("anna", channel, "Text");
    const before = [tasksIn(project.open), tasksIn(project.hidden)];
    expect(await make("cara", channel, id)).toEqual({
      status: "project_forbidden",
    });
    for (const at of [project.hidden, project.far, randomUUID(), "x"]) {
      expect(await make("ben", channel, id, at)).toEqual({
        status: "project_not_found",
      });
    }
    expect(await make("anna", channel, id, project.far)).toEqual({
      status: "project_not_found",
    });
    expect(await make("owner", channel, id)).toEqual({ status: "not_joined" });
    for (const who of [agent, as("guest"), as("outsider")]) {
      expect(await make(who, channel, id)).toEqual(NOT_FOUND);
    }
    expect(await make("anna", channel, randomUUID())).toEqual(NOT_FOUND);
    expect([tasksIn(project.open), tasksIn(project.hidden)]).toEqual(before);
    expect(await message("anna", channel, id)).toMatchObject({
      seq,
      links: [],
    });
    // Nor with somebody else's task when the database is asked directly.
    const other = await task("Fremd");
    expect(
      acting(as("ben"), `SELECT app.link_chat_task('${id}', '${other.id}')`),
    ).toContain("may not add");
    await deleteChatMessage(as("anna"), ws.own, channel, id, 1);
    expect(await make("ben", channel, id)).toEqual({
      status: "already_deleted",
    });
  });

  it("is only one, also of many at once, until it is in the trash", async () => {
    const channel = await filled("anna", "open", ["ben"]);
    const { id } = await written("ben", channel, "Einmal");
    const before = tasksIn(project.open);
    const results = await Promise.all(
      Array.from({ length: 6 }, (_, i) =>
        make(i % 2 ? "anna" : "ben", channel, id),
      ),
    );
    const [one, ...others] = results.filter(
      (it) => it.status === "created",
    ) as Awaited<ReturnType<typeof made>>[];
    expect(others).toEqual([]);
    expect(results.filter(({ status }) => status === "task_exists")).toEqual(
      Array.from({ length: 5 }, () => ({
        status: "task_exists",
        taskId: one!.taskId,
      })),
    );
    expect(tasksIn(project.open)).toBe(before + 1);

    await deleteTask(as("anna"), one!.taskId, 1);
    expect(await linksOf("ben", channel, id)).toEqual([`task ${one!.taskId}`]);
    expect(await look("ben", ["task", one!.taskId])).toEqual([
      { kind: "task", id: one!.taskId, access: false },
    ]);
    // The next one lies where only anna sees it: to the others it is there and nothing more.
    const next = await made("anna", channel, id, project.hidden);
    expect(await make("ben", channel, id)).toEqual({
      status: "task_exists",
      taskId: null,
    });
    expect((await message("ben", channel, id)).links).toEqual([
      { kind: "task", id: next.taskId, madeHere: true },
    ]);
    expect(await look("ben", ["task", next.taskId])).toEqual([
      { kind: "task", id: next.taskId, access: false },
    ]);
    expect(
      await listChatBacklinks(as("ben"), "task", next.taskId, {
        limit: 10,
        after: null,
      }),
    ).toBeNull();
  });

  it("holds up nobody who writes, and leaves nothing when the message is deleted meanwhile", async () => {
    const channel = await filled("anna", "open", ["ben"]);
    const { id } = await written("anna", channel, "Gleich weg");
    const before = tasksIn(project.open);
    const session = databaseSession();
    let making: ReturnType<typeof make>;
    try {
      // What a new task has to wait for.
      await session.run(
        `BEGIN; SELECT 1 FROM app.project WHERE id = '${project.open}' FOR UPDATE; SELECT 1 FROM app.place WHERE id = '${project.open}' FOR UPDATE;`,
      );
      making = make("ben", channel, id);
      await written("anna", channel, "Weiter");
      await deleteChatMessage(as("anna"), ws.own, channel, id, 1);
    } finally {
      await session.end();
    }
    expect(await making).toEqual({ status: "already_deleted" });
    expect(tasksIn(project.open)).toBe(before);
  });
});

describe("the messages that name a task or page", () => {
  it("come from channels that the reader may read, without a hint at others", async () => {
    const open = await filled("anna", "open", ["ben"]);
    const secret = await filled("anna", "private", ["ben"]);
    const { id, shortId } = await task("Besprochen");
    const text = `[x](${taskAt(id)})`;
    const [one, two, three] = [
      await written("anna", open, text),
      await written("anna", secret, `Vertraulich ${text}`),
      await written("ben", open, `Zu ${shortId}`),
    ];
    const reply = await written("ben", open, text, one.id);
    const found = async (n: Name) =>
      (await namedAt(n, "task", id)).items.map(({ id }) => id);
    expect(await found("ben")).toEqual([reply.id, three.id, two.id, one.id]);
    for (const n of ["cara", "owner"] as const) {
      expect(await namedAt(n, "task", id)).toMatchObject({ next: null });
      expect(JSON.stringify(await namedAt(n, "task", id))).not.toMatch(
        /Vertraulich/,
      );
      expect(await found(n)).toEqual([reply.id, three.id, one.id]);
    }
    await leaveChatChannel(as("ben"), ws.own, secret);
    expect(await found("ben")).toEqual([reply.id, three.id, one.id]);

    // In pages, each once.
    const paged: string[] = [];
    let after: ChatBacklinkCursor | null = null;
    do {
      const page: Awaited<ReturnType<typeof namedAt>> =
        (await listChatBacklinks(as("anna"), "task", id, { limit: 1, after }))!;
      paged.push(...page.items.map(({ id }) => id));
      after = page.next;
    } while (after);
    expect(paged).toEqual([reply.id, three.id, two.id, one.id]);

    for (const who of [agent, as("guest"), as("outsider")]) {
      expect(
        await listChatBacklinks(who, "task", id, { limit: 10, after: null }),
      ).toBeNull();
    }
  });

  it("end with their channel", async () => {
    const channel = await filled("anna", "open", ["ben"]);
    const { id } = await task("Bleibt");
    const first = await written(
      "anna",
      channel,
      `[x](${taskAt(id)}) ${mention("ben")}`,
    );
    await made("ben", channel, first.id);
    await deleteChatChannel(as("anna"), ws.own, channel, 1);
    expect((await namedAt("anna", "task", id)).items).toEqual([]);
    admin(
      `UPDATE app.chat_channel SET deleted_at = now() - interval '31 days' WHERE id = '${channel}';`,
    );
    await purgeChatChannels(() => false);
    expect(
      sql(
        `SELECT (SELECT count(*) FROM app.chat_message_link WHERE channel_id = '${channel}')
              + (SELECT count(*) FROM app.chat_message_mention WHERE channel_id = '${channel}')`,
      ),
    ).toBe("0");
    expect(await getTask(as("anna"), id, ["id"])).not.toBeNull();
  });
});

describe("in the channel of a project", () => {
  it("everybody there can be mentioned, whoever edits makes tasks and only they read it", async () => {
    const at = randomUUID();
    admin(`INSERT INTO app.project (id, workspace_id, name) VALUES ('${at}', '${ws.own}', 'Keller');
INSERT INTO app.place_member (place_id, workspace_id, kind, user_id, role_id) VALUES
  ${(
    [
      ["anna", "project_manager"],
      ["ben", "project_viewer"],
      ["guest", "project_commenter"],
    ] as const
  )
    .map(
      ([n, key]) =>
        `('${at}', '${ws.own}', 'project', '${ids[n]}', ${role(key)})`,
    )
    .join(",")};`);
    const place = { kind: "project" as const, id: at };
    const turned = await switchPlaceChat(as("anna"), place, true);
    if (turned.status !== "switched") throw new Error(turned.status);
    const channel = turned.chat.channel!.id;
    const mentionable = async (n: Name) =>
      (
        await listMentionable(
          as(n),
          { kind: "chat_channel", id: channel },
          { limit: 100, after: null },
        )
      )?.items.map(({ name }) => name) ?? null;
    for (const n of ["anna", "ben", "guest"] as const) {
      expect(await mentionable(n)).toEqual(["anna", "ben", "guest", "owner"]);
    }
    expect(await mentionable("cara")).toBeNull();

    const { id } = await task("Regal", project.open);
    const first = await written(
      "guest",
      channel,
      `[x](${taskAt(id)}) ${mention("ben")} ${mention("cara")}`,
    );
    expect(first.mentions).toEqual([person("ben")]);
    expect(await state("ben", channel, first.id)).toEqual([0, 0]);
    // The task is seen by others as well, the message only by those in the project.
    const backlinks = async (n: Name) =>
      (await namedAt(n, "task", id)).items.map(({ id, channel }) => [
        id,
        channel.kind,
        channel.archived,
      ]);
    expect(await backlinks("anna")).toEqual([[first.id, "place", false]]);
    expect(await backlinks("cara")).toEqual([]);

    expect(await make("ben", channel, first.id, at)).toEqual({
      status: "read_only",
    });
    expect(await make("guest", channel, first.id, at)).toEqual({
      status: "project_forbidden",
    });
    expect(await make("cara", channel, first.id)).toEqual(NOT_FOUND);
    expect(tasksIn(at)).toBe(0);
    const { taskId } = await made("anna", channel, first.id, at);
    expect(await linksOf("guest", channel, first.id)).toEqual([
      `task ${id}`,
      `task ${taskId}`,
    ]);

    const kept = await written("anna", channel, "Bleibt");
    const version = Number(
      sql(`SELECT version FROM app.project WHERE id = '${at}'`),
    );
    const archived = await changeProject(as("anna"), at, {
      version,
      archived: true,
    });
    expect(archived.status).toBe("changed");
    expect(await make("anna", channel, kept.id)).toEqual({
      status: "archived",
    });
    expect(await backlinks("anna")).toEqual([[first.id, "place", true]]);
  });
});
