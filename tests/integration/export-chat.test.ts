import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { z } from "zod";
import { workspaceExportSchema } from "@/lib/api/endpoints/workspace-export";
import type { Actor } from "@/lib/auth/actor";
import {
  createChatChannel,
  createTaskFromChatMessage,
  deleteChatMessage,
  inviteToChatChannel,
  leaveChatChannel,
  openChatConversation,
  setChatReaction,
  writeChatMessage,
  writeChatReply,
  type ChatChannelKind,
} from "@/lib/chat";
import { stillHolds } from "@/lib/permissions";
import { createApiTokenValue } from "@/lib/tokens/token";
import {
  baseUrl,
  compose,
  filesScanned,
  psql,
  psqlSession,
  waitFor,
} from "./stack";
import { unpacked } from "./unpacked";

// The chat in the exports of a workspace and of the own personal area, over HTTP with sessions: who gets which channel,
// that a direct message is with nobody but its two, and what is in both. It is written through psql-db.ts.
vi.mock("@/lib/db", async () => import("./psql-db"));

const run = randomBytes(4).toString("hex");
const names = ["owner", "anna", "ben", "guest"] as const;
type Name = (typeof names)[number];
const byName = <T>(make: (n: Name) => T) =>
  Object.fromEntries(names.map((n) => [n, make(n)])) as Record<Name, T>;
const ids = byName(() => randomUUID());
const sessions = byName(() => randomBytes(24).toString("hex"));
const cookies = {} as Record<Name, string>;
const token = { id: randomUUID(), ...createApiTokenValue() };
const ws = randomUUID();
/** anna edits in it, ben does not see it. */
const project = randomUUID();
const teamspace = randomUUID();
const chat = {} as Record<
  | ("open" | "private" | "lead" | "archived" | "trashed")
  | ("place" | "off" | "direct" | "foreign" | "empty"),
  string
>;
const message = {} as Record<"first" | "gone" | "task" | "hidden", string>;
let task = "";
const file = {} as Record<"open" | "private" | "place" | "direct", string>;
/** More than one page of messages, and of the replies to one of them. */
const MANY = 250;

/** Text that only those may get who read where it stands. */
const secret = {
  private: `privat${run}`,
  lead: `leitung${run}`,
  trashed: `papierkorb${run}`,
  direct: `direkt${run}`,
  foreign: `fremd${run}`,
  gone: `zurueckgenommen${run}`,
  off: `ausgeschaltet${run}`,
};

const list = (values: string[]) => values.map((v) => `'${v}'`).join(",");
const sql = (text: string) => psql("postgres", text);
const admin = (text: string) =>
  expect(psqlSession("postgres", text), text).not.toMatch(/ERROR|FATAL/);
const role = (key: string) =>
  `(SELECT id FROM app.role WHERE workspace_id IS NULL AND key = '${key}')`;
const as = (n: Name): Actor => ({ accountId: ids[n] });

const send = (
  method: string,
  path: string,
  who: Name | null,
  body?: object | string,
) =>
  fetch(new URL(`/api/v1${path}`, baseUrl), {
    method,
    headers: {
      ...(who
        ? { Cookie: cookies[who], Origin: new URL(baseUrl).origin }
        : { Authorization: `Bearer ${token.token}` }),
      ...(method !== "GET" && { "Idempotency-Key": randomUUID() }),
      ...(typeof body === "object" && { "Content-Type": "application/json" }),
    },
    body: typeof body === "object" ? JSON.stringify(body) : body,
  });
// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function ok<T = any>(answer: Promise<Response>, status = 200) {
  const response = await answer;
  const text = await response.text();
  expect(response.status, text).toBe(status);
  return (text ? JSON.parse(text) : null) as T;
}
/** Again while other exports of the stack take the places. */
async function download(path: string, who: Name | null): Promise<Buffer> {
  const response = await waitFor(
    () => send("GET", path, who),
    ({ status }) => status !== 429 && status !== 503,
    60_000,
    500,
  );
  const content = Buffer.from(await response.arrayBuffer());
  expect(response.status, content.toString("utf8", 0, 500)).toBe(200);
  return content;
}

type Exported = z.infer<typeof workspaceExportSchema>;
function parsed(text: string): Exported {
  // Only the own personal area has these two, which the schema of the workspace does not name.
  const { personalArea, taskReferences, ...raw } = JSON.parse(text);
  expect(personalArea === undefined).toBe(taskReferences === undefined);
  // The names of what the schema does not know are missing after parsing.
  expect(workspaceExportSchema.parse(raw)).toEqual(raw);
  return raw;
}
async function exported(who: Name | null) {
  const text = (await download(`/workspaces/${ws}/export`, who)).toString();
  return { text, document: parsed(text) };
}
const namesOf = ({ chatChannels }: Exported) =>
  chatChannels.map(({ name }) => name);

async function newChannel(n: Name, name: string, kind: ChatChannelKind) {
  const made = await createChatChannel(as(n), ws, { name, kind });
  if (made.status !== "created") throw new Error(made.status);
  return made.channel.id;
}
async function write(n: Name, channel: string, body: string, files?: string[]) {
  const id = randomUUID();
  expect(
    await writeChatMessage(as(n), ws, channel, { id, body, files }),
  ).toMatchObject({ status: "created" });
  return id;
}
async function converse(n: Name, other: Name) {
  const opened = await openChatConversation(as(n), ws, ids[other]);
  if (opened.status !== "opened") throw new Error(opened.status);
  return opened.conversation.id;
}
const upload = async (channel: string, name: string) =>
  (
    await ok<{ id: string }>(
      send(
        "POST",
        `/workspaces/${ws}/chat-channels/${channel}/files?name=${name}`,
        "anna",
        `Inhalt ${name}`,
      ),
      201,
    )
  ).id;

beforeAll(async () => {
  // A task that is made from a message has its links read.
  vi.stubEnv("PUBLIC_URL", new URL(baseUrl).origin);
  vi.stubEnv("BETTER_AUTH_SECRET", "x".repeat(32));
  const key = compose([
    ...["exec", "-T", "app", "printenv", "BETTER_AUTH_SECRET"],
  ]).trim();
  for (const n of names) {
    const signature = createHmac("sha256", key)
      .update(sessions[n])
      .digest("base64");
    cookies[n] =
      `qatlas-one.session_token=${encodeURIComponent(`${sessions[n]}.${signature}`)}`;
  }
  admin(`INSERT INTO app.auth_user (id, name, email, email_verified) VALUES
  ${names.map((n) => `('${ids[n]}', '${n}', '${n}-exportchat-${run}@qatlas-one.test', true)`).join(",")};
INSERT INTO app.auth_session (id, expires_at, token, updated_at, user_id) VALUES
  ${names.map((n) => `('${randomUUID()}', now() + interval '1 hour', '${sessions[n]}', now(), '${ids[n]}')`).join(",")};
INSERT INTO app.api_token (id, user_id, name, token_hash, prefix)
  VALUES ('${token.id}', '${ids.anna}', 'exportchat ${run}', '${token.hash}', '${token.displayPrefix}');
INSERT INTO app.workspace (id, name) VALUES ('${ws}', 'ExportChat ${run}');
INSERT INTO app.workspace_member (workspace_id, user_id, role_id) VALUES
  ${names.map((n) => `('${ws}', '${ids[n]}', ${role(n === "owner" || n === "guest" ? n : "member")})`).join(",")};
INSERT INTO app.project (id, workspace_id, name) VALUES ('${project}', '${ws}', 'Vorhaben');
INSERT INTO app.teamspace (id, workspace_id, name) VALUES ('${teamspace}', '${ws}', 'Handbuch');
INSERT INTO app.place_member (place_id, workspace_id, kind, user_id, role_id) VALUES
  ('${project}', '${ws}', 'project', '${ids.anna}', ${role("project_editor")});`);

  chat.open = await newChannel("anna", "Offen", "open");
  chat.private = await newChannel("anna", "Geheim/Kreis", "private");
  chat.archived = await newChannel("anna", "Alt", "open");
  chat.trashed = await newChannel("anna", "Weg", "open");
  chat.lead = await newChannel("owner", "Leitung", "private");
  for (const id of [chat.open, chat.private]) {
    await inviteToChatChannel(as("anna"), ws, id, ids.ben);
  }
  const place = async (path: string, enabled: boolean) =>
    ok(send("PUT", `${path}/chat-channel`, "owner", { enabled }));
  chat.place = (await place(`/projects/${project}`, true)).channel.id;
  chat.off = (await place(`/teamspaces/${teamspace}`, true)).channel.id;

  file.open = await upload(chat.open, "offen.txt");
  file.private = await upload(chat.private, "geheim.txt");
  file.place = await upload(chat.place, "plan.txt");
  chat.direct = await converse("anna", "ben");
  file.direct = await upload(chat.direct, "direkt.txt");
  await filesScanned(ws);

  message.first = await write("anna", chat.open, "Wer hilft?", [file.open]);
  message.gone = await write("anna", chat.open, secret.gone);
  message.task = await write("anna", chat.open, "Bitte erledigen");
  await writeChatReply(as("ben"), ws, chat.open, message.first, {
    ...{ id: randomUUID(), body: "Ich, **gern**" },
  });
  await setChatReaction(as("ben"), ws, chat.open, message.first, {
    ...{ emoji: "👍", reacted: true },
  });
  await deleteChatMessage(as("anna"), ws, chat.open, message.gone, 1);
  const made = await createTaskFromChatMessage(
    ...[as("anna"), ws, chat.open],
    ...[message.task, project],
  );
  if (made.status !== "created") throw new Error(made.status);
  task = sql(
    `SELECT task_id FROM app.chat_message WHERE id = '${message.task}'`,
  );
  message.hidden = await write("ben", chat.private, secret.private);
  await write("anna", chat.private, "", [file.private]);
  await write("owner", chat.lead, secret.lead);
  await write("anna", chat.trashed, secret.trashed);
  await write("anna", chat.place, "Zum Plan", [file.place]);
  await write("owner", chat.off, secret.off);
  await place(`/teamspaces/${teamspace}`, false);
  admin(`UPDATE app.chat_channel SET archived_at = now() WHERE id = '${chat.archived}';
UPDATE app.chat_channel SET deleted_at = now() WHERE id = '${chat.trashed}';`);
  // As after a deletion by the retention the positions have gaps.
  admin(`INSERT INTO app.chat_message (id, channel_id, position, seq, created_by, body)
  SELECT gen_random_uuid(), '${chat.archived}', n * 3, n * 3, '${ids.anna}', 'Nr ' || n FROM generate_series(1, ${MANY}) n;
INSERT INTO app.chat_thread (id, channel_id, last_position, replies, last_reply_at)
  SELECT id, '${chat.archived}', ${MANY}, ${MANY}, now() FROM app.chat_message WHERE channel_id = '${chat.archived}' AND position IN (6, 9);
INSERT INTO app.chat_message (id, channel_id, thread_id, thread_position, seq, created_by, body)
  SELECT gen_random_uuid(), t.channel_id, t.id, n, 1000 + (row_number() OVER ()), '${ids.anna}', 'Antwort ' || n
    FROM app.chat_thread t CROSS JOIN generate_series(1, ${MANY}) n WHERE t.channel_id = '${chat.archived}';
UPDATE app.chat_head SET last_position = ${MANY * 3}, last_seq = 100000 WHERE channel_id = '${chat.archived}';`);

  await write("anna", chat.direct, secret.direct, [file.direct]);
  await writeChatReply(as("ben"), ws, chat.direct, await idOf(chat.direct), {
    ...{ id: randomUUID(), body: `Antwort ${secret.direct}` },
  });
  chat.foreign = await converse("ben", "owner");
  await write("ben", chat.foreign, secret.foreign);
  chat.empty = await converse("anna", "owner");
}, 180_000);
const idOf = async (channel: string) =>
  sql(
    `SELECT id FROM app.chat_message WHERE channel_id = '${channel}' AND position = 1`,
  );

afterAll(() => {
  const accounts = list(Object.values(ids));
  admin(`DELETE FROM app.auth_rate_limit WHERE key LIKE '%|/api/v1' AND split_part(key, '|', 1) IN
  (SELECT id::text FROM app.api_token WHERE user_id IN (${accounts}) UNION SELECT unnest(ARRAY[${accounts}]));
DELETE FROM app.job WHERE type = 'personal-exports.run' AND payload ->> 'workspaceId' = '${ws}';
DELETE FROM app.workspace WHERE id = '${ws}';
DELETE FROM app.account_event WHERE target_id IN (${accounts}) OR actor_id IN (${accounts});
DELETE FROM app.auth_user WHERE id IN (${accounts});
DELETE FROM app.file_finding WHERE workspace_id = '${ws}';
INSERT INTO app.job (type) VALUES ('files.cleanup');`);
});

/** What no export of the workspace has, whoever makes it. */
const NEVER = () => [
  ...[secret.direct, secret.foreign, secret.trashed, secret.gone, secret.off],
  ...[chat.direct, chat.foreign, chat.empty, chat.trashed, chat.off],
  ...[file.direct, "@qatlas-one.test"],
];
function lacks(text: string, words: string[]) {
  for (const word of words) expect(text).not.toContain(word);
}

describe("the export of the workspace", () => {
  it("has the channels that the account reads, and of the others only the number", async () => {
    const shown = {} as Record<Name, Awaited<ReturnType<typeof exported>>>;
    for (const n of names) shown[n] = await exported(n);
    const { owner, anna, ben, guest } = shown;
    const general = sql(
      `SELECT name FROM app.chat_channel WHERE workspace_id = '${ws}' AND is_general`,
    );
    // An owner as well does not learn more of a private one than that there is one more.
    expect(namesOf(owner.document)).toEqual([
      ...[general, "Alt", "Leitung", "Offen", "Vorhaben"],
    ]);
    expect(namesOf(anna.document)).toEqual([
      ...[general, "Alt", "Geheim/Kreis", "Offen", "Vorhaben"],
    ]);
    expect(namesOf(ben.document)).toEqual([
      ...[general, "Alt", "Geheim/Kreis", "Offen"],
    ]);
    expect(namesOf(guest.document)).toEqual([]);
    // Without those in the trash or switched off, and without the direct conversations, of which every one of them would
    // make another number.
    expect(
      names.map((n) => shown[n].document.notIncluded.chatChannels),
    ).toEqual([1, 1, 2, 6]);
    for (const n of names) {
      expect(shown[n].document.notIncluded.directMessages).toBe(true);
      expect(shown[n].document).not.toHaveProperty("directMessages");
      lacks(shown[n].text, NEVER());
    }
    lacks(owner.text, [
      ...[secret.private, chat.private, file.private, "Geheim", "geheim.txt"],
      message.hidden,
    ]);
    lacks(anna.text, [secret.lead, chat.lead, "Leitung"]);
    lacks(ben.text, [secret.lead, chat.lead, chat.place, project, task]);
  });

  it("has the messages with their threads, a deleted one without its text", async () => {
    const { document } = await exported("anna");
    const of = (id: string) =>
      document.chatChannels.find((channel) => channel.id === id)!;
    const person = (n: Name) => ({ id: ids[n], name: n });
    expect(of(chat.open)).toEqual({
      ...{ id: chat.open, kind: "open", general: false, name: "Offen" },
      ...{ description: "", archived: false, place: null },
      messages: [
        {
          ...{ id: message.first, author: person("anna"), body: "Wer hilft?" },
          ...{ createdAt: expect.any(String), editedAt: null, deletedAt: null },
          reactions: [{ emoji: "👍", people: [person("ben")] }],
          ...{ mentions: [], taskId: null },
          files: [
            {
              ...{ id: file.open, name: "offen.txt", scanStatus: "clean" },
              ...{ contentType: expect.any(String), size: 16 },
            },
          ],
          replies: [
            expect.objectContaining({
              ...{ author: person("ben"), body: "Ich, **gern**" },
            }),
          ],
        },
        expect.objectContaining({
          ...{ id: message.gone, body: null, deletedAt: expect.any(String) },
          ...{ files: [], replies: [] },
        }),
        expect.objectContaining({ id: message.task, taskId: task }),
      ],
    });
    // Who does not see the task does not learn that there is one.
    const { document: ofBen } = await exported("ben");
    expect(
      ofBen.chatChannels
        .find(({ id }) => id === chat.open)!
        .messages.find(({ id }) => id === message.task),
    ).toMatchObject({ body: "Bitte erledigen", taskId: null });

    expect(of(chat.place)).toMatchObject({
      ...{ kind: "place", place: { id: project, kind: "project" } },
    });
    // It lies in the project, where the export has it like any other.
    expect(document.files.map(({ id }) => id)).toContain(file.place);
    expect(document.files.map(({ id }) => id)).not.toContain(file.open);

    const { archived, messages } = of(chat.archived);
    expect(archived).toBe(true);
    const upTo = (text: string) =>
      Array.from({ length: MANY }, (_, i) => `${text} ${i + 1}`);
    expect(messages.map(({ body }) => body)).toEqual(upTo("Nr"));
    expect(
      messages.flatMap(({ replies }, i) => (replies.length > 0 ? i : [])),
    ).toEqual([1, 2]);
    for (const i of [1, 2]) {
      expect(messages[i]!.replies.map(({ body }) => body)).toEqual(
        upTo("Antwort"),
      );
    }
  });

  it("has nothing of the chat for a token", async () => {
    const { document, text } = await exported(null);
    expect(document.chatChannels).toEqual([]);
    expect(document.notIncluded).toMatchObject({
      ...{ chatChannels: null, directMessages: true },
    });
    // The description of the task leads to the channel, which says no more than that.
    lacks(text, [...NEVER(), secret.private, chat.private, "Wer hilft?"]);
  });

  it("has them as Markdown as well in an archive, with their files", async () => {
    const path = `/workspaces/${ws}/export/archive`;
    const anna = await unpacked(await download(path, "anna"));
    const document = parsed(anna.get("export.json")!.toString());
    for (const { path: at, name } of document.chatChannels) {
      expect(anna.get(at!)!.toString()).toContain(`# ${name}`);
    }
    const closed = anna.get("chat/Geheim-Kreis.md")!.toString();
    expect(closed).toContain(`\n> ${secret.private}\n`);
    expect(anna.get("chat/Offen.md")!.toString()).toContain(
      "Antwort von **ben**",
    );
    for (const [key, name] of [
      ["open", "offen.txt"],
      ["private", "geheim.txt"],
      ["place", "plan.txt"],
    ] as const) {
      const at = `files/${file[key]}/${name}`;
      expect(anna.get(at)?.toString(), at).toBe(`Inhalt ${name}`);
    }
    expect(JSON.parse(anna.get("missing.json")!.toString()).files).toEqual([]);

    const owner = await unpacked(await download(path, "owner"));
    for (const [entries, words] of [
      [anna, NEVER()],
      [owner, [...NEVER(), secret.private, "eheim", file.private]],
    ] as const) {
      lacks([...entries.keys()].join("\n"), [...words]);
      for (const content of entries.values()) {
        lacks(content.toString(), [...words]);
      }
    }
  });

  it("breaks off when the account no longer reads a channel in it", async () => {
    const held = { chats: [chat.open, chat.private] };
    expect(await stillHolds(as("ben"), ws, held)).toBe(true);
    expect(await stillHolds(as("owner"), ws, held)).toBe(false);
    await leaveChatChannel(as("ben"), ws, chat.private);
    expect(await stillHolds(as("ben"), ws, held)).toBe(false);
    await inviteToChatChannel(as("anna"), ws, chat.private, ids.ben);
  });
});

describe("the export of the own personal area", () => {
  const EXPORT = `/workspaces/${ws}/personal-area/export`;
  async function own(who: Name | null, n: Name) {
    await ok(send("POST", EXPORT, who), 201);
    const state = await waitFor(
      async () =>
        sql(
          `SELECT status FROM app.personal_export WHERE workspace_id = '${ws}' AND account_id = '${ids[n]}'`,
        ),
      (found) => found !== "pending",
      90_000,
      200,
    );
    expect(state).toBe("ready");
    const entries = await unpacked(await download(`${EXPORT}/content`, who));
    return {
      entries,
      document: parsed(entries.get("export.json")!.toString()),
    };
  }

  it("has the own direct conversations, and no channel and nothing of others", async () => {
    await ok(send("PUT", `/workspaces/${ws}/personal-area`, "anna"));
    const { entries, document } = await own("anna", "anna");
    expect(document).toMatchObject({
      ...{ chatChannels: [], notIncluded: { directMessages: false } },
      directMessages: [
        {
          ...{ id: chat.direct, person: { id: ids.ben, name: "ben" } },
          path: "chat/ben.md",
          messages: [
            {
              ...{ author: { id: ids.anna }, body: secret.direct },
              files: [{ id: file.direct, name: "direkt.txt" }],
              replies: [{ author: { id: ids.ben } }],
            },
          ],
        },
      ],
    });
    // Without the one that nobody has written in.
    expect(document.directMessages).toHaveLength(1);
    expect(entries.get("chat/ben.md")!.toString()).toContain(
      `> Antwort ${secret.direct}`,
    );
    expect(entries.get(`files/${file.direct}/direkt.txt`)!.toString()).toBe(
      "Inhalt direkt.txt",
    );
    for (const content of [...entries.keys(), ...entries.values()]) {
      lacks(content.toString(), [
        ...[secret.foreign, chat.foreign, chat.empty, "@qatlas-one.test"],
        ...[secret.private, secret.lead, chat.open, chat.private],
      ]);
    }
  }, 180_000);

  it("has none of them for a token, and says so", async () => {
    const { entries, document } = await own(null, "anna");
    expect(document.directMessages).toEqual([]);
    expect(document.notIncluded.directMessages).toBe(true);
    for (const content of entries.values()) {
      lacks(content.toString(), [secret.direct, chat.direct, file.direct]);
    }
  }, 180_000);
});
