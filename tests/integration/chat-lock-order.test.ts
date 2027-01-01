import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  createChatChannel,
  inviteToChatChannel,
  openChatConversation,
  writeChatMessage,
  writeChatReply,
} from "@/lib/chat";
import {
  baseUrl,
  databaseSession,
  isWaiting,
  psql,
  psqlSession,
} from "./stack";

// A workspace is deleted while the worker does something in its chat. People write through the operations, which run
// through psql-db.ts. What the worker does is called with SQL here, so that both overlap for sure.
vi.mock("@/lib/db", async () => import("./psql-db"));

const anna = randomUUID();
const ben = randomUUID();
const workspaces: string[] = [];

function admin(sql: string): void {
  expect(psqlSession("postgres", sql), sql).not.toMatch(/ERROR|FATAL/);
}
function made<T extends { status: string }, S extends T["status"]>(
  result: T,
  status: S,
) {
  if (result.status !== status) throw new Error(result.status);
  return result as Extract<T, { status: S }>;
}

beforeAll(() => {
  // A mention has the links of the message read.
  vi.stubEnv("PUBLIC_URL", new URL(baseUrl).origin);
  vi.stubEnv("BETTER_AUTH_SECRET", "x".repeat(32));
  admin(`INSERT INTO app.auth_user (id, name, email, email_verified) VALUES
  ('${anna}', 'Anna', '${anna}@qatlas-one.test', true), ('${ben}', 'Ben', '${ben}@qatlas-one.test', true);`);
});
afterAll(() => {
  vi.unstubAllEnvs();
  admin(`DELETE FROM app.workspace WHERE id IN (${workspaces.map((id) => `'${id}'`).join(",")});
DELETE FROM app.auth_user WHERE id IN ('${anna}', '${ben}');`);
});

function workspace(): string {
  const id = randomUUID();
  workspaces.push(id);
  admin(`INSERT INTO app.workspace (id, name) VALUES ('${id}', 'Lock order');
INSERT INTO app.workspace_member (workspace_id, user_id, role_id)
  SELECT '${id}', a.id, r.id FROM unnest(ARRAY['${anna}', '${ben}']::uuid[]) a (id), app.role r
   WHERE r.workspace_id IS NULL AND r.key = 'member';`);
  return id;
}
async function channelIn(ws: string) {
  const { channel } = made(
    await createChatChannel({ accountId: anna }, ws, {
      name: "Runde",
      kind: "open",
    }),
    "created",
  );
  await inviteToChatChannel({ accountId: anna }, ws, channel.id, ben);
  return channel.id;
}
async function written(
  accountId: string,
  ws: string,
  channel: string,
  body = "Text",
) {
  const input = { id: randomUUID(), body };
  made(await writeChatMessage({ accountId }, ws, channel, input), "created");
  return input.id;
}

/** What the worker calls, and a row that the deletion takes before one that the worker holds by then. */
type Work = { ws: string; call: string; row?: [table: string, id: string] };
/** ben is told of the message. The worker of the stack must not do it first. */
function telling(ws: string, message: string, event: string): Work {
  admin(
    `DELETE FROM app.job WHERE type = 'notifications.chat' AND payload ->> 'workspaceId' = '${ws}';`,
  );
  return {
    ws,
    call: `SELECT app.tell_of_chat_message('${message}', '${ben}', '${event}')`,
    row: ["chat_message", message],
  };
}

const ofMessages: [string, () => Promise<Work>][] = [
  [
    "telling of a direct message",
    async () => {
      const ws = workspace();
      const { conversation } = made(
        await openChatConversation({ accountId: anna }, ws, ben),
        "opened",
      );
      const message = await written(anna, ws, conversation.id);
      return telling(ws, message, "chat_direct");
    },
  ],
  [
    "telling of a message in a channel",
    async () => {
      const ws = workspace();
      const mention = `[@Ben](qatlas-one:account/${ben})`;
      const message = await written(anna, ws, await channelIn(ws), mention);
      return telling(ws, message, "chat_mention");
    },
  ],
  [
    "telling of a reply in a thread",
    async () => {
      const ws = workspace();
      const channel = await channelIn(ws);
      const thread = await written(ben, ws, channel);
      const reply = { id: randomUUID(), body: "Antwort" };
      made(
        await writeChatReply({ accountId: anna }, ws, channel, thread, reply),
        "created",
      );
      return telling(ws, reply.id, "chat_reply");
    },
  ],
];
const others: [string, () => Promise<Work>][] = [
  [
    "letting a time for the messages count",
    async () => {
      const ws = workspace();
      admin(
        `UPDATE app.workspace_setting SET chat_next_days = 30, chat_next_from = now() - interval '1 minute' WHERE workspace_id = '${ws}';`,
      );
      return { ws, call: "SELECT app.begin_chat_days()" };
    },
  ],
  [
    "deleting messages that are over",
    async () => {
      const ws = workspace();
      const channel = await channelIn(ws);
      const message = await written(anna, ws, channel);
      admin(`UPDATE app.chat_message SET created_at = now() - interval '90 days' WHERE id = '${message}';
UPDATE app.workspace_setting SET chat_days = 30 WHERE workspace_id = '${ws}';`);
      return {
        ws,
        call: `SELECT app.purge_expired_chat('${channel}', 100)`,
        row: ["chat_message", message],
      };
    },
  ],
  [
    "deleting files that nobody has sent",
    async () => {
      const ws = workspace();
      const channel = await channelIn(ws);
      const file = randomUUID();
      admin(`BEGIN;
INSERT INTO app.file (id, workspace_id, channel_id, name, created_by, only_for, created_at)
  VALUES ('${file}', '${ws}', '${channel}', 'a.txt', '${anna}', '${anna}', now() - interval '25 hours');
INSERT INTO app.file_version (file_id, workspace_id, number, name, content_type, size, sha256, storage_key, created_by, scan_state, scanned_at)
  VALUES ('${file}', '${ws}', 1, 'a.txt', 'text/plain', 1, repeat('0', 64), '${randomUUID()}', '${anna}', 'clean', now());
INSERT INTO app.chat_message_file (file_id, channel_id) VALUES ('${file}', '${channel}');
COMMIT;`);
      return {
        ws,
        call: "SELECT app.purge_spare_chat_files()",
        row: ["file", file],
      };
    },
  ],
];

const toldOf = `SELECT count(*) FROM app.notification WHERE account_id = '${ben}'`;
const left = (ws: string) =>
  psql(
    "postgres",
    `SELECT (SELECT count(*) FROM app.workspace WHERE id = '${ws}')
          + (SELECT count(*) FROM app.chat_channel WHERE workspace_id = '${ws}')
          + (SELECT count(*) FROM app.chat_head WHERE workspace_id = '${ws}')
          + (SELECT count(*) FROM app.file WHERE workspace_id = '${ws}')
          + (${toldOf})`,
  );

describe("the deletion of a workspace", () => {
  it.each([...ofMessages, ...others])(
    "goes first when it began before %s",
    async (_, begin) => {
      const { ws, call, row } = await begin();
      const deletion = databaseSession();
      const worker = databaseSession();
      try {
        // As far as a deletion that has not come to what the worker holds.
        await deletion.run(`BEGIN; SELECT 1 FROM app.workspace WHERE id = '${ws}' FOR UPDATE;
${row ? `SELECT 1 FROM app.${row[0]} WHERE id = '${row[1]}' FOR UPDATE;` : ""}`);
        const marker = randomUUID();
        const worked = worker.run(`BEGIN; ${call} /* ${marker} */; COMMIT;`);
        expect(await isWaiting(marker)).toBe("1");
        expect(
          await deletion.run(
            `DELETE FROM app.workspace WHERE id = '${ws}'; COMMIT;`,
          ),
        ).not.toContain("ERROR");
        expect(await worked).not.toContain("ERROR");
      } finally {
        await Promise.all([deletion.end(), worker.end()]);
      }
      expect(left(ws)).toBe("0");
    },
  );

  it.each([...ofMessages, ...others])("waits for %s", async (_, begin) => {
    const { ws, call } = await begin();
    const deletion = databaseSession();
    const worker = databaseSession();
    try {
      const worked = await worker.run(`BEGIN; ${call}; ${toldOf};`);
      expect(worked).not.toContain("ERROR");
      if (call.includes("tell_of")) expect(worked).toMatch(/\b1$/);
      const marker = randomUUID();
      const deleted = deletion.run(
        `DELETE FROM app.workspace WHERE id = '${ws}' /* ${marker} */;`,
      );
      expect(await isWaiting(marker)).toBe("1");
      expect(await worker.run("COMMIT;")).not.toContain("ERROR");
      expect(await deleted).not.toContain("ERROR");
    } finally {
      await Promise.all([deletion.end(), worker.end()]);
    }
    expect(left(ws)).toBe("0");
  });
});
