// Fills a throwaway, migrated database with a chat of 500 members, 1,000 channels and a million
// messages and measures what it costs to read, list, write and deliver to open streams. All data is
// made up.
//
//   npx esbuild tests/load/chat.ts --bundle --platform=node --external:pg-native --outfile=<file>.js
//   MEASURE_ADMIN_URL=postgres://postgres:…@host/db MEASURE_APP_URL=postgres://buketz_app:…@host/db
//     node <file>.js fill | measure [part of a case name] | expire
//
// fill refuses a database that holds accounts, measure one that fill did not fill. The admin URL must
// be a superuser. Sizes come from MEASURE_MEMBERS, MEASURE_CHANNELS, MEASURE_MESSAGES,
// MEASURE_STREAMS, MEASURE_RUNS, MEASURE_BURST and MEASURE_RATE (messages a second of the burst).
// Writes are committed. Exits with 1 when the median of the last messages of the largest channel or
// of the first page of the channel list with unread counts takes 200 ms or more, or that of a single
// message until all streams have it 1,000 ms or more. All other numbers are only printed.
//
// expire makes every message old and lets the worker delete all of them while somebody writes, first in the channel that
// is deleted from, then beside it. Afterwards the database is of no more use to measure. Exits with 1 when 95 of 100 of
// these writes do not stay below 200 ms or one takes 1,000 ms or more, or when a message is left.
import { createHash, randomUUID } from "node:crypto";
import { Client } from "pg";
import type { Actor } from "@/lib/auth/actor";
import * as chat from "@/lib/chat";
import { closePool, query } from "@/lib/db";
import { openChangeStream } from "@/lib/sync/stream";

const env = (name: string, fallback: number) =>
  Number(process.env[name] ?? fallback);
const MEMBERS = env("MEASURE_MEMBERS", 500);
/** The general one included. */
const CHANNELS = env("MEASURE_CHANNELS", 1000);
const MESSAGES = env("MEASURE_MESSAGES", 1_000_000);
const STREAMS = env("MEASURE_STREAMS", 50);
const RUNS = env("MEASURE_RUNS", 21);
const BURST = env("MEASURE_BURST", 100);
const RATE = env("MEASURE_RATE", 10);
/** Channels of the typical account and of the one that has read nothing, the general one included. */
const TYPICAL = Math.min(50, CHANNELS - 1);
/** So many of the last messages of the largest channel have a thread, the last one a long one. */
const THREADS = Math.min(1000, Math.floor(MESSAGES * 0.1));
const LONG_THREAD = 1000;
/** The largest channel holds this share of all messages. */
const BIG_SHARE = 0.32;
const READ_LIMIT_MS = 200;
const STREAM_LIMIT_MS = 1000;
const DELIVERY_TIMEOUT_MS = 60_000;
const MARKER = "Chat measurement";

const uuid = (key: string) => {
  const hex = createHash("md5").update(key).digest("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
};
const account = (n: number): Actor => ({ accountId: uuid(`account ${n}`) });
// Account 1 is the owner. Accounts 5 to 8 and the one in all channels make the small channel.
const ALL = account(2);
const TYPICAL_ACCOUNT = account(3);
const BEHIND = account(4);
const FIRST_STREAM = 10;
const WORKSPACE = uuid("workspace");
const BIG = uuid("channel 1");
/** The channel with five members. */
const SMALL = uuid(`channel ${CHANNELS - 1}`);

function data(): string[] {
  const ws = `'${WORKSPACE}'::uuid`;
  const id = (key: string) => `md5(${key})::uuid`;
  const person = (n: string) => id(`'account ' || ${n}`);
  const role = (key: string) =>
    `(SELECT id FROM app.role WHERE workspace_id IS NULL AND level = 'workspace' AND key = '${key}')`;
  /** Read state from everything down to nothing, in quarters. */
  const readSoFar = (user: string) =>
    `CASE WHEN ${user} = '${BEHIND.accountId}' THEN 0
          ELSE t.n * (abs(hashtext(${user}::text || t.channel_id::text) % 5)) / 4 END`;
  const big = Math.floor(MESSAGES * BIG_SHARE);
  return [
    `INSERT INTO app.auth_user (id, name, email, email_verified)
       SELECT ${person("n")}, 'Konto ' || n, 'konto' || n || '@measure.test', true
         FROM generate_series(1, ${MEMBERS}) n`,
    // With triggers: the workspace brings its general channel, every member joins it.
    `INSERT INTO app.workspace (id, name) VALUES (${ws}, '${MARKER}')`,
    `INSERT INTO app.workspace_member (workspace_id, user_id, role_id)
       SELECT ${ws}, ${person("n")}, CASE WHEN n = 1 THEN ${role("owner")} ELSE ${role("member")} END
         FROM generate_series(1, ${MEMBERS}) n`,
    "SET session_replication_role = replica",
    `INSERT INTO app.chat_channel (id, workspace_id, kind, name, created_by)
       SELECT ${id("'channel ' || i")}, ${ws}, CASE WHEN i % 2 = 1 THEN 'open' ELSE 'private' END,
              'Channel ' || lpad(i::text, 6, '0'), '${ALL.accountId}'
         FROM generate_series(1, ${CHANNELS - 1}) i`,
    `INSERT INTO app.chat_head (channel_id, workspace_id)
       SELECT ${id("'channel ' || i")}, ${ws} FROM generate_series(1, ${CHANNELS - 1}) i`,
    `INSERT INTO app.chat_channel_member (channel_id, workspace_id, user_id, manages, joined_at)
       SELECT ${id("'channel ' || i")}, ${ws}, u.id, u.id = '${ALL.accountId}', now() - interval '900 days'
         FROM generate_series(1, ${CHANNELS - 1}) i
        CROSS JOIN LATERAL (
          SELECT '${ALL.accountId}'::uuid AS id
          UNION ALL
          SELECT a FROM unnest(ARRAY['${TYPICAL_ACCOUNT.accountId}', '${BEHIND.accountId}']::uuid[]) a
           WHERE i < ${TYPICAL}
          UNION ALL
          SELECT ${person("n")} FROM generate_series(5, ${MEMBERS}) n
           WHERE CASE WHEN i = ${CHANNELS - 1} THEN n <= 8
                      ELSE abs(hashtext(n || ':' || i) % 20) = 0 END) u`,
    // The largest channel, then the others by rank, the general one first.
    `CREATE TEMP TABLE total AS
       WITH ranked AS (
         SELECT c.id AS channel_id,
                row_number() OVER (ORDER BY c.is_general DESC, c.name)::float8 AS rank
           FROM app.chat_channel c WHERE c.workspace_id = ${ws} AND c.id <> '${BIG}'
       ), shared AS (
         SELECT channel_id, floor(${MESSAGES - big} / rank / (SELECT sum(1 / rank) FROM ranked))::bigint AS n
           FROM ranked
       )
       SELECT channel_id, n FROM shared
       UNION ALL SELECT '${BIG}'::uuid, ${MESSAGES} - (SELECT sum(n) FROM shared)::bigint`,
    // A few percent are deleted, and a few each are written by the three measured accounts.
    `INSERT INTO app.chat_message (id, channel_id, position, seq, created_by, body, created_at, deleted_at)
       SELECT ${id("t.channel_id::text || ':' || k")}, t.channel_id, k, k,
              CASE WHEN r < 3 THEN '${ALL.accountId}'::uuid
                   WHEN r < 6 THEN '${TYPICAL_ACCOUNT.accountId}'
                   WHEN r < 9 THEN '${BEHIND.accountId}'
                   ELSE ${person(`(5 + (k * 7) % ${MEMBERS - 4})`)} END,
              CASE WHEN d >= 3 THEN 'Nachricht ' || k || repeat(' Wort', (5 + k % 40)::int) END,
              at, CASE WHEN d < 3 THEN at END
         FROM total t
        CROSS JOIN generate_series(1, t.n) k
        CROSS JOIN LATERAL (SELECT abs(hashtext('a' || t.channel_id::text || k) % 100) AS r,
                                   abs(hashtext('d' || t.channel_id::text || k) % 100) AS d,
                                   now() - interval '1 day' - (t.n - k) * interval '1 minute' AS at) x
        ORDER BY t.channel_id, k`,
    `UPDATE app.chat_head h SET last_position = t.n, last_seq = t.n FROM total t WHERE h.channel_id = t.channel_id`,
    `UPDATE app.chat_channel_member m SET read_position = ${readSoFar("m.user_id")}
       FROM total t WHERE m.channel_id = t.channel_id`,
    // The first three accounts take part in every thread, and everybody of them has read half of it.
    `CREATE TEMP TABLE thread AS
       SELECT m.id, m.created_by, CASE WHEN h.last_position = m.position THEN ${LONG_THREAD} ELSE 5 END AS n,
              sum(CASE WHEN h.last_position = m.position THEN ${LONG_THREAD} ELSE 5 END) OVER (ORDER BY m.position) AS upto
         FROM app.chat_message m JOIN app.chat_head h ON h.channel_id = m.channel_id
        WHERE m.channel_id = '${BIG}' AND m.position > h.last_position - ${THREADS}`,
    `INSERT INTO app.chat_thread (id, channel_id, last_position, replies, last_reply_at)
       SELECT id, '${BIG}', n, n, now() - (random() * interval '30 days') FROM thread`,
    `INSERT INTO app.chat_message (id, channel_id, thread_id, thread_position, seq, created_by, body)
       SELECT ${id("t.id::text || ':' || k")}, '${BIG}', t.id, k, h.last_seq + t.upto - t.n + k,
              ${person(`(5 + (k * 7) % ${MEMBERS - 4})`)}, 'Antwort ' || k
         FROM thread t JOIN app.chat_head h ON h.channel_id = '${BIG}' CROSS JOIN generate_series(1, t.n) k`,
    `UPDATE app.chat_head h SET last_seq = h.last_seq + (SELECT sum(n) FROM thread) WHERE h.channel_id = '${BIG}'`,
    `INSERT INTO app.chat_thread_member (thread_id, user_id, channel_id, read_position)
       SELECT t.id, a, '${BIG}', t.n / 2
         FROM thread t CROSS JOIN unnest(ARRAY['${ALL.accountId}', '${TYPICAL_ACCOUNT.accountId}', '${BEHIND.accountId}']::uuid[]) a`,
    // Three emojis of ten people each at the last messages.
    `INSERT INTO app.chat_reaction (message_id, emoji, user_id, channel_id)
       SELECT m.id, e, ${person("n")}, m.channel_id
         FROM app.chat_message m JOIN app.chat_head h ON h.channel_id = m.channel_id
        CROSS JOIN unnest(ARRAY['👍', '🎉', '👀']) e CROSS JOIN generate_series(1, ${Math.min(10, MEMBERS)}) n
        WHERE m.channel_id = '${BIG}' AND m.position > h.last_position - 100`,
    "SET session_replication_role = origin",
    "VACUUM ANALYZE",
  ];
}

async function fill(admin: Client): Promise<void> {
  const { rows } = await admin.query<{ empty: boolean }>(
    "SELECT NOT EXISTS (SELECT 1 FROM app.auth_user) AS empty",
  );
  if (!rows[0]!.empty) throw new Error("The database holds accounts");
  for (const statement of data()) {
    const start = performance.now();
    await admin.query(statement);
    const seconds = (performance.now() - start) / 1000;
    if (seconds > 5) {
      console.error(`${seconds.toFixed(0)} s: ${statement.slice(0, 90)}`);
    }
  }
  const check = await admin.query<{
    messages: number;
    channels: number;
    broken: number;
  }>(
    `SELECT sum(h.last_position)::float8 AS messages, count(*)::integer AS channels,
            count(*) FILTER (WHERE
              h.last_seq <> (SELECT max(m.seq) FROM app.chat_message m WHERE m.channel_id = h.channel_id) OR
              h.last_position <>
                (SELECT count(m.position) FROM app.chat_message m WHERE m.channel_id = h.channel_id))::integer AS broken
       FROM app.chat_head h`,
  );
  const { messages, channels, broken } = check.rows[0]!;
  if (broken || messages !== MESSAGES || channels !== CHANNELS) {
    throw new Error(
      `Filled wrong: ${messages} messages, ${channels} channels, ${broken} heads off`,
    );
  }
  console.log(`Filled ${messages} messages in ${channels} channels.`);
}

// ----------------------------------------------------------------------------------------- cases

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function ok<T extends { status: string }>(result: T, ...expected: string[]) {
  if (!expected.includes(result.status)) throw new Error(result.status);
  return result;
}

function found<T>(result: T | null): T {
  if (result === null) throw new Error("not_found");
  return result;
}

/** Prints the row of a case and returns its median. */
function report(name: string, times: number[], result: string): number {
  times.sort((a, b) => a - b);
  const median = times[Math.floor(times.length / 2)]!;
  const p95 = times[Math.ceil(times.length * 0.95) - 1]!;
  console.log(
    `| ${name} | ${median.toFixed(1)} | ${p95.toFixed(1)} | ${times.at(-1)!.toFixed(1)} | ${result} |`,
  );
  return median;
}

/** A case returns what it did. A limit of the median, when it has one. */
type Case = [name: string, run: () => Promise<string>, limit?: number];

async function cases(): Promise<Case[]> {
  const big = found(await chat.getChatChannel(ALL, WORKSPACE, BIG));
  const deep = Math.floor(big.lastPosition * 0.05) + 1;
  const long = await longThread();

  const channels = async (actor: Actor, pages: number) => {
    let after: chat.ChatCursor | null = null;
    let count = 0;
    let unread = 0;
    for (let page = 0; page < pages; page++) {
      const result: chat.ChatChannelPage = found(
        await chat.listChatChannels(actor, WORKSPACE, {
          limit: 100,
          after,
          joined: true,
        }),
      );
      count += result.items.length;
      for (const item of result.items) unread += item.unread ?? 0;
      after = result.next;
      if (!after) break;
    }
    return `${count} channels, ${unread} unread`;
  };

  const reads = (
    [
      ["account in all channels", ALL],
      ["typical account", TYPICAL_ACCOUNT],
      ["account that has read nothing", BEHIND],
    ] as const
  ).flatMap(([who, actor]): Case[] => [
    [
      `${who}: last 50 messages of the largest channel (${big.memberCount} members)`,
      async () => {
        const page = found(
          await chat.listChatMessages(actor, WORKSPACE, BIG, {
            limit: 50,
            before: null,
          }),
        );
        return `${page.items.length} messages`;
      },
      READ_LIMIT_MS,
    ],
    [
      `${who}: page far back`,
      async () => {
        const page = found(
          await chat.listChatMessages(actor, WORKSPACE, BIG, {
            limit: 50,
            before: deep,
          }),
        );
        return `${page.items.length} messages`;
      },
    ],
    [
      `${who}: changes after an old cursor`,
      async () => {
        const result = await chat.listChatMessageChanges(
          actor,
          WORKSPACE,
          BIG,
          {
            after: deep,
            limit: 50,
          },
        );
        if (result.status !== "ok") throw new Error(result.status);
        return `${result.items.length} messages`;
      },
    ],
    [
      `${who}: last 50 replies of a thread with ${LONG_THREAD}`,
      async () => {
        const page = found(
          await chat.listChatReplies(actor, WORKSPACE, BIG, long, {
            limit: 50,
            before: null,
          }),
        );
        return `${page.items.length} replies`;
      },
      READ_LIMIT_MS,
    ],
    [
      `${who}: threads with unread, first 50`,
      async () => {
        const page = found(
          await chat.listChatThreads(actor, WORKSPACE, {
            limit: 50,
            after: null,
          }),
        );
        return `${page.items.length} threads, ${page.unread} unread`;
      },
      READ_LIMIT_MS,
    ],
    [
      `${who}: channel list with unread, first 100`,
      () => channels(actor, 1),
      READ_LIMIT_MS,
    ],
    [
      `${who}: channel list with unread, all pages`,
      () => channels(actor, Infinity),
    ],
  ]);

  const write =
    (channelId: string): Case[1] =>
    async () =>
      ok(
        await chat.writeChatMessage(ALL, WORKSPACE, channelId, {
          id: randomUUID(),
          body: "Measured message",
        }),
        "created",
      ).status;
  const small = found(await chat.getChatChannel(ALL, WORKSPACE, SMALL));
  const general = await generalChannel();

  let reacted = false;
  let position =
    found(await chat.getChatChannel(BEHIND, WORKSPACE, BIG)).readPosition ?? 0;
  return [
    ...reads,
    [`write in a channel of ${small.memberCount} members`, write(SMALL)],
    [`write in a channel of ${general.memberCount} members`, write(general.id)],
    [
      "reply in a thread",
      async () =>
        ok(
          await chat.writeChatReply(ALL, WORKSPACE, BIG, long, {
            id: randomUUID(),
            body: "Measured reply",
          }),
          "created",
        ).status,
    ],
    [
      "react to a message",
      async () => {
        reacted = !reacted;
        const result = await chat.setChatReaction(ALL, WORKSPACE, BIG, long, {
          emoji: "🚀",
          reacted,
        });
        return ok(result, "changed").status;
      },
    ],
    [
      "set the read state",
      async () => {
        position += 1;
        const result = await chat.readChatChannel(
          BEHIND,
          WORKSPACE,
          BIG,
          position,
        );
        return ok(result, "read").status;
      },
    ],
  ];
}

/** The message whose thread is the long one, whatever was measured since. */
async function longThread(): Promise<string> {
  for (let before: number | null = null; ;) {
    const page: chat.ChatMessagePage = found(
      await chat.listChatMessages(ALL, WORKSPACE, BIG, { limit: 100, before }),
    );
    const message = page.items.find(
      ({ thread }) => (thread?.replies ?? 0) >= LONG_THREAD,
    );
    if (message) return message.id;
    before = page.next;
    if (before === null) throw new Error("No long thread");
  }
}

async function generalChannel(): Promise<chat.ChatChannel> {
  let after: chat.ChatCursor | null = null;
  do {
    const page: chat.ChatChannelPage = found(
      await chat.listChatChannels(ALL, WORKSPACE, { limit: 100, after }),
    );
    const general = page.items.find((item) => item.general);
    if (general) return general;
    after = page.next;
  } while (after);
  throw new Error("No general channel");
}

/** Opens the streams in the general channel and measures until the last one has a message. */
async function streams(only: string, slow: string[]): Promise<void> {
  const single = `message to ${STREAMS} streams, one at a time`;
  const burst = `message to ${STREAMS} streams, ${RATE} a second`;
  if (![single, burst].some((name) => name.includes(only))) return;
  const general = (await generalChannel()).id;
  const stop = new AbortController();
  /** How many streams have a message and when the last one got it. */
  const arrived = new Map<string, { count: number; last: number }>();
  let ready = 0;
  let failure: unknown;
  const open = Array.from({ length: STREAMS }, async (_, i) => {
    const actor = account(FIRST_STREAM + i);
    const stream = await openChangeStream(actor, WORKSPACE, {
      after: null,
      // Stands in for looking up the session after every read.
      authenticated: async () => {
        const { rows } = await query("SELECT 1 FROM auth_user WHERE id = $1", [
          actor.accountId,
        ]);
        return rows.length === 1;
      },
    });
    if (stream.status !== "ok") throw new Error(stream.status);
    let first = true;
    for await (const batch of stream.follow(stop.signal)) {
      if (first) ready += 1;
      first = false;
      for (const event of batch) {
        if (event.type === "end") throw new Error(event.reason);
        if (event.type !== "chat" || !event.message) continue;
        const seen = arrived.get(event.message.id) ?? { count: 0, last: 0 };
        arrived.set(event.message.id, {
          count: seen.count + 1,
          last: performance.now(),
        });
      }
    }
  });
  for (const stream of open) stream.catch((error) => (failure = error));

  const until = async (done: () => boolean) => {
    const deadline = performance.now() + DELIVERY_TIMEOUT_MS;
    while (!done()) {
      if (failure) throw failure;
      if (performance.now() > deadline) {
        throw new Error("The streams did not get everything in time");
      }
      await sleep(2);
    }
  };
  const send = async (n: number) => {
    const id = randomUUID();
    const start = performance.now();
    const written = chat.writeChatMessage(
      account(FIRST_STREAM + (n % STREAMS)),
      WORKSPACE,
      general,
      { id, body: "Measured message" },
    );
    ok(await written, "created");
    await until(() => arrived.get(id)?.count === STREAMS);
    return arrived.get(id)!.last - start;
  };

  try {
    await until(() => ready === STREAMS);
    // Lets the listener settle before the first message.
    await sleep(1000);
    await send(0);
    if (single.includes(only)) {
      const times: number[] = [];
      for (let i = 0; i < RUNS; i++) {
        times.push(await send(i));
        await sleep(100);
      }
      const median = report(single, times, `${RUNS} messages`);
      if (median >= STREAM_LIMIT_MS) slow.push(single);
    }
    if (burst.includes(only)) {
      const began = performance.now();
      const sent: Promise<number>[] = [];
      for (let i = 0; i < BURST; i++) {
        sent.push(send(i));
        await sleep(began + ((i + 1) * 1000) / RATE - performance.now());
      }
      report(burst, await Promise.all(sent), `${BURST} messages`);
    }
  } finally {
    stop.abort();
  }
}

async function measure(admin: Client, only: string): Promise<void> {
  const { rows } = await admin.query(
    "SELECT 1 FROM app.workspace WHERE name = $1",
    [MARKER],
  );
  if (!rows.length) throw new Error("The database is not filled");
  console.log(
    `${MEMBERS} members, ${CHANNELS} channels, ${MESSAGES} messages, ${RUNS} runs.\n`,
  );
  console.log("| Case | Median ms | P95 ms | Maximum ms | Result |");
  console.log("| --- | ---: | ---: | ---: | --- |");
  const slow: string[] = [];
  for (const [name, run, limit] of await cases()) {
    if (!name.includes(only)) continue;
    // The first run only fills the caches.
    let result = await run();
    const times: number[] = [];
    for (let i = 0; i < RUNS; i++) {
      const start = performance.now();
      result = await run();
      times.push(performance.now() - start);
    }
    const median = report(name, times, result);
    if (limit !== undefined && median >= limit) slow.push(name);
  }
  await streams(only, slow);
  if (slow.length) {
    console.error(`Over the limit: ${slow.join("; ")}`);
    process.exitCode = 1;
  }
}

const WRITE_LIMIT_MS = 200;
const LONGEST_WRITE_MS = 1000;

/** Writes at the rate until the work is done, and returns how long each took. */
async function writesDuring(work: Promise<unknown>): Promise<number[]> {
  let done = false;
  const finished = work.finally(() => (done = true));
  // Whatever fails is thrown at the end.
  finished.catch(() => {});
  const times: number[] = [];
  while (!done) {
    const start = performance.now();
    ok(
      await chat.writeChatMessage(ALL, WORKSPACE, BIG, {
        id: randomUUID(),
        body: "Während gelöscht wird",
      }),
      "created",
    );
    const took = performance.now() - start;
    times.push(took);
    await sleep(Math.max(0, 1000 / RATE - took));
  }
  await finished;
  return times;
}

async function expire(admin: Client): Promise<void> {
  const owner = account(1);
  await admin.query(
    "UPDATE app.auth_user SET two_factor_enabled = true WHERE id = $1",
    [owner.accountId],
  );
  await admin.query(
    `INSERT INTO app.auth_two_factor (secret, backup_codes, user_id, verified)
       SELECT 'x', 'x', $1, true
        WHERE NOT EXISTS (SELECT 1 FROM app.auth_two_factor WHERE user_id = $1)`,
    [owner.accountId],
  );
  console.log("| Case | Median ms | P95 ms | Maximum ms | Result |");
  console.log("| --- | ---: | ---: | ---: | --- |");
  const slow: string[] = [];
  const check = (name: string, times: number[], result: string) => {
    report(name, times, result);
    const p95 = times[Math.ceil(times.length * 0.95) - 1]!;
    if (p95 >= WRITE_LIMIT_MS || times.at(-1)! >= LONGEST_WRITE_MS) {
      slow.push(name);
    }
  };
  check("writing with no deletion", await writesDuring(sleep(20_000)), "");

  for (const [name, where] of [
    ["writing in the channel that is deleted from", "= $1"],
    ["writing beside the deletion in all other channels", "<> $1"],
  ] as const) {
    const { rowCount } = await admin.query(
      `UPDATE app.chat_message SET created_at = created_at - interval '60 days' WHERE channel_id ${where}`,
      [BIG],
    );
    await admin.query(
      `UPDATE app.chat_thread SET last_reply_at = last_reply_at - interval '60 days' WHERE channel_id ${where}`,
      [BIG],
    );
    await admin.query("VACUUM ANALYZE");
    const version = found(
      await chat.getChatRetention(owner, WORKSPACE),
    ).version;
    const asked = performance.now();
    const preview = await chat.changeChatRetention(owner, WORKSPACE, {
      days: 30,
      version,
      confirmed: null,
    });
    const told =
      preview.status === "confirmation_required"
        ? `${preview.messages} messages told in ${(performance.now() - asked).toFixed(0)} ms, `
        : "";
    await admin.query(
      "UPDATE app.workspace_setting SET chat_days = 30 WHERE workspace_id = $1",
      [WORKSPACE],
    );
    const start = performance.now();
    const times = await writesDuring(
      chat.purgeExpiredChatMessages(() => false),
    );
    const seconds = (performance.now() - start) / 1000;
    check(
      name,
      times,
      `${told}${rowCount} deleted in ${seconds.toFixed(0)} s, ${times.length} written`,
    );
  }
  const { rows } = await admin.query<{ left: number }>(
    "SELECT count(*)::integer AS left FROM app.chat_message WHERE created_at < now() - interval '1 day'",
  );
  if (rows[0]!.left) throw new Error(`${rows[0]!.left} messages are left`);
  if (slow.length) {
    console.error(`Over the limit: ${slow.join("; ")}`);
    process.exitCode = 1;
  }
}

async function main(): Promise<void> {
  const [mode, only = ""] = process.argv.slice(2);
  const { MEASURE_ADMIN_URL, MEASURE_APP_URL } = process.env;
  if (
    !MEASURE_ADMIN_URL ||
    !MEASURE_APP_URL ||
    !["fill", "measure", "expire"].includes(mode ?? "")
  ) {
    throw new Error(
      "Expected fill, measure or expire, and MEASURE_ADMIN_URL and MEASURE_APP_URL of a throwaway database",
    );
  }
  if (
    CHANNELS < 3 ||
    STREAMS < 1 ||
    MEMBERS < FIRST_STREAM + STREAMS - 1 ||
    MESSAGES < CHANNELS * 10 ||
    RUNS < 1 ||
    BURST < 1 ||
    RATE <= 0
  ) {
    throw new Error(
      "MEASURE_CHANNELS >= 3, MEASURE_MEMBERS >= MEASURE_STREAMS + 9, MEASURE_MESSAGES >= 10 per channel",
    );
  }
  const admin = new Client({ connectionString: MEASURE_ADMIN_URL });
  await admin.connect();
  try {
    if (mode === "fill") return await fill(admin);
    const app = new URL(MEASURE_APP_URL);
    Object.assign(process.env, {
      DB_HOST: app.hostname,
      DB_PORT: app.port || "5432",
      DB_NAME: app.pathname.slice(1),
      DB_USER: app.username,
      DB_PASSWORD: decodeURIComponent(app.password),
    });
    try {
      if (mode === "expire") await expire(admin);
      else await measure(admin, only);
    } finally {
      await closePool();
    }
  } finally {
    await admin.end();
  }
}

main()
  .catch((error: unknown) => {
    console.error(error);
    process.exitCode = 1;
  })
  // The listener of the streams holds its connection for as long as the process runs.
  .finally(() => process.exit());
