// Accounts write at the same time over the service collab while others read along: 5 writers on each
// of 10 pages, 500 open connections in all. Each writer adds a few characters every INTERVAL_MS, and
// every change must reach every connection of its page and the database. Creates its data with SQL
// and removes it again. Use a throwaway database.
//
//   npx esbuild tests/load/page-live.ts --bundle --platform=node --external:pg-native
//     --outfile=<dir>/page-live.js
//   COLLAB_URL=ws://<collab>:3001 PUBLIC_URL=<as the service> BETTER_AUTH_SECRET=<as the service>
//     MEASURE_ADMIN_URL=postgres://postgres:…@<db>/<name> node <dir>/page-live.js
//
// BLOCKS sets the paragraphs per page (20), SECONDS the time of writing (30), INTERVAL_MS the time
// between two changes of a writer (100), DRAIN_SECONDS how long to wait for the rest (90). STATS
// names a file to report CPU and memory from, filled meanwhile on the Docker host:
//
//   while :; do t=$(date +%s%3N); docker stats --no-stream --format '{{.Name}} {{.CPUPerc}} {{.MemUsage}}'
//     <collab> <db> | sed "s/^/$t /"; sleep 1; done >> <file>
import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { loadavg } from "node:os";
import { monitorEventLoopDelay } from "node:perf_hooks";
import * as decoding from "lib0/decoding";
import * as encoding from "lib0/encoding";
import { Client } from "pg";
import * as Y from "yjs";
import { collabPath } from "@/lib/pages/collab-protocol";
import { FRAGMENT } from "@/lib/pages/collab/state";
import { FORMAT_VERSION } from "@/lib/pages/format/types";

const PAGES = 10;
const WRITERS_PER_PAGE = 5;
const CONNECTIONS = 500;
/** The service holds at most 500 that are not let in yet. */
const OPEN_AT_ONCE = 25;

const BLOCKS = Number(process.env.BLOCKS ?? 20);
const SECONDS = Number(process.env.SECONDS ?? 30);
const INTERVAL_MS = Number(process.env.INTERVAL_MS ?? 100);
const DRAIN_SECONDS = Number(process.env.DRAIN_SECONDS ?? 90);

const required = (name: string) => {
  const value = process.env[name];
  if (!value) throw new Error(`Environment variable ${name} is missing`);
  return value;
};
const url = required("COLLAB_URL");
const origin = new URL(required("PUBLIC_URL")).origin;
const secret = required("BETTER_AUTH_SECRET");
const db = new Client({ connectionString: required("MEASURE_ADMIN_URL") });

// Message types of Hocuspocus and y-protocols.
const SYNC = 0;
const AUTH = 2;
const SYNC_STATUS = 8;
const PING = 9;
const PONG = 10;
const STEP_1 = 0;
const UPDATE = 2;

const run = randomBytes(4).toString("hex");
const workspace = randomUUID();
const project = randomUUID();
const type = randomUUID();
const pages = Array.from({ length: PAGES }, () => randomUUID());
const accounts = Array.from({ length: CONNECTIONS }, (_, n) => ({
  id: randomUUID(),
  session: randomBytes(24).toString("hex"),
  page: n % PAGES,
  isWriter: n < PAGES * WRITERS_PER_PAGE,
}));
type Account = (typeof accounts)[number];

/** By marker: writer * 1e6 + number of the change. */
const sentAt = new Map<number, number>();
const acks: { sent: number; ms: number }[] = [];
const arrivals: { sent: number; ms: number }[] = [];
const closed: string[] = [];
let isWriting = false;

async function setup(): Promise<void> {
  const list = (rows: string[]) => rows.join(",");
  const role = (key: string) =>
    `(SELECT id FROM app.role WHERE workspace_id IS NULL AND key = '${key}')`;
  const markdown = Array.from(
    { length: BLOCKS },
    (_, n) => `Absatz ${n} mit etwas Text, wie er auf einer Seite steht.`,
  ).join("\n\n");
  await db.query(`BEGIN;
INSERT INTO app.auth_user (id, name, email, email_verified) VALUES
  ${list(accounts.map(({ id }, n) => `('${id}', 'Live ${n}', 'live-${n}-${run}@buketz.test', true)`))};
INSERT INTO app.auth_session (id, expires_at, token, updated_at, user_id) VALUES
  ${list(accounts.map(({ id, session }) => `('${randomUUID()}', now() + interval '1 hour', '${session}', now(), '${id}')`))};
INSERT INTO app.workspace (id, name) VALUES ('${workspace}', 'Live ${run}');
INSERT INTO app.workspace_member (workspace_id, user_id, role_id) VALUES
  ${list(accounts.map(({ id }) => `('${workspace}', '${id}', ${role("member")})`))};
INSERT INTO app.project (id, workspace_id, name) VALUES ('${project}', '${workspace}', 'P');
INSERT INTO app.place_member (place_id, workspace_id, kind, user_id, role_id) VALUES
  ${list(accounts.map(({ id, isWriter }) => `('${project}', '${workspace}', 'project', '${id}', ${role(isWriter ? "project_editor" : "project_viewer")})`))};
INSERT INTO app.page_type (id, workspace_id, name, position) VALUES ('${type}', '${workspace}', 'Plan', 2);
INSERT INTO app.page (id, workspace_id, place_id, position, title, type_id, created_by) VALUES
  ${list(pages.map((id, n) => `('${id}', '${workspace}', '${project}', ${n + 1}, 'Seite ${n}', '${type}', '${accounts[0]!.id}')`))};
INSERT INTO app.page_version (page_id, workspace_id, number, title, type_id, content, created_by) VALUES
  ${list(pages.map((id, n) => `('${id}', '${workspace}', 1, 'Seite ${n}', '${type}', '${markdown}', '${accounts[0]!.id}')`))};
COMMIT;`);
}

async function cleanUp(): Promise<void> {
  const users = accounts.map(({ id }) => `'${id}'`).join(",");
  const remove = () =>
    db.query(`DELETE FROM app.job WHERE key IN
  (SELECT id::text FROM app.page WHERE workspace_id = '${workspace}');
DELETE FROM app.workspace WHERE id = '${workspace}';
DELETE FROM app.auth_user WHERE id IN (${users});`);
  // A service that is still busy with the last changes can deadlock with this.
  for (let attempt = 1; ; attempt++) {
    try {
      await remove();
      return;
    } catch (error) {
      if (attempt === 5 || (error as { code?: string }).code !== "40P01") {
        throw error;
      }
      await pause(1_000);
    }
  }
}

/** A browser that speaks just enough of the protocol, so that 500 of them fit in one process. */
class Connection {
  readonly seen = new Set<number>();
  /** Kept by the writers and one reader per page, to build their documents. */
  readonly updates: Uint8Array[] = [];
  private socket!: WebSocket;
  private readonly unconfirmed: number[] = [];
  private doc: Y.Doc | null = null;

  constructor(
    readonly account: Account,
    private readonly writer: number,
    private readonly keeps: boolean,
  ) {}

  open(): Promise<void> {
    const { session, page } = this.account;
    const signature = createHmac("sha256", secret)
      .update(session)
      .digest("base64");
    const headers = {
      Origin: origin,
      Cookie: `buketz.session_token=${encodeURIComponent(`${session}.${signature}`)}`,
    };
    const pageId = pages[page]!;
    this.socket = new WebSocket(url + collabPath(pageId), { headers } as never);
    this.socket.binaryType = "arraybuffer";
    return new Promise((resolve, reject) => {
      this.socket.onopen = () => {
        this.send(AUTH, (encoder) => {
          encoding.writeVarUint(encoder, 0);
          encoding.writeVarString(encoder, String(FORMAT_VERSION));
        });
        this.send(SYNC, (encoder) => {
          encoding.writeVarUint(encoder, STEP_1);
          encoding.writeVarUint8Array(
            encoder,
            Y.encodeStateVector(new Y.Doc()),
          );
        });
      };
      this.socket.onclose = ({ code, reason }) => {
        if (isWriting) closed.push(`${code} ${reason}`);
        reject(new Error(`closed: ${code} ${reason}`));
      };
      this.socket.onmessage = ({ data }) => this.receive(data, resolve);
    });
  }

  close(): void {
    this.socket.close();
  }

  private send(kind: number, write: (encoder: encoding.Encoder) => void) {
    const encoder = encoding.createEncoder();
    encoding.writeVarString(encoder, pages[this.account.page]!);
    encoding.writeVarUint(encoder, kind);
    write(encoder);
    this.socket.send(encoding.toUint8Array(encoder));
  }

  private receive(data: ArrayBuffer, ready: () => void) {
    const now = performance.now();
    const message = new Uint8Array(data);
    if (message.length === 1 && message[0] === PING) {
      this.socket.send(Uint8Array.of(PONG));
      return;
    }
    const decoder = decoding.createDecoder(message);
    decoding.readVarString(decoder);
    const kind = decoding.readVarUint(decoder);
    if (kind === SYNC_STATUS) {
      const sent = this.unconfirmed.shift();
      if (sent !== undefined && decoding.readVarUint(decoder) === 1) {
        acks.push({ sent, ms: now - sent });
      }
      return;
    }
    if (kind !== SYNC) return;
    const step = decoding.readVarUint(decoder);
    if (step === STEP_1) return;
    const update = decoding.readVarUint8Array(decoder);
    if (this.keeps) this.updates.push(update.slice());
    if (step !== UPDATE) return ready();
    const text = Buffer.from(update).toString("latin1");
    for (const [, writer, n] of text.matchAll(/~(\d+)n(\d+)~/g)) {
      const marker = Number(writer) * 1e6 + Number(n);
      if (Number(writer) === this.writer || this.seen.has(marker)) continue;
      this.seen.add(marker);
      const sent = sentAt.get(marker)!;
      arrivals.push({ sent, ms: now - sent });
    }
  }

  /** One change of a few characters at the end of the own paragraph. */
  write(n: number): void {
    if (!this.doc) {
      this.doc = new Y.Doc();
      for (const update of this.updates) Y.applyUpdate(this.doc, update);
      this.doc.on("update", (update: Uint8Array) => {
        const sent = sentAt.get(this.writer * 1e6 + this.sending)!;
        this.unconfirmed.push(sent);
        this.send(SYNC, (encoder) => {
          encoding.writeVarUint(encoder, UPDATE);
          encoding.writeVarUint8Array(encoder, update);
        });
      });
    }
    const block = this.doc
      .getXmlFragment(FRAGMENT)
      .get(Math.floor(this.writer / PAGES)) as Y.XmlElement;
    const text = block.get(0) as Y.XmlText;
    this.sending = n;
    sentAt.set(this.writer * 1e6 + n, performance.now());
    text.insert(text.length, `~${this.writer}n${n}~`);
  }

  private sending = 0;
}

const pause = (ms: number) => new Promise((done) => setTimeout(done, ms));

const percentile = (sorted: number[], share: number) =>
  sorted[Math.ceil(sorted.length * share) - 1]?.toFixed(0) ?? "-";

function row(name: string, samples: { ms: number }[]) {
  const sorted = samples.map(({ ms }) => ms).sort((a, b) => a - b);
  console.log(
    `| ${name} | ${sorted.length} | ${percentile(sorted, 0.5)} | ${percentile(sorted, 0.95)} | ${percentile(sorted, 1)} |`,
  );
}

function usage(from: number, to: number) {
  const file = process.env.STATS;
  if (!file) return;
  const units: Record<string, number> = { KiB: 1 / 1024, MiB: 1, GiB: 1024 };
  const byName = new Map<string, { cpu: number; mib: number }[]>();
  for (const line of readFileSync(file, "utf8").split("\n")) {
    const match = /^(\d+) (\S+) ([\d.]+)% ([\d.]+)(\w+)/.exec(line);
    if (!match || Number(match[1]) < from || Number(match[1]) > to) continue;
    const [, , name, cpu, memory, unit] = match;
    const samples = byName.get(name!) ?? [];
    samples.push({ cpu: Number(cpu), mib: Number(memory) * units[unit!]! });
    byName.set(name!, samples);
  }
  console.log("\n| Container | Samples | CPU % avg | CPU % max | MiB max |");
  console.log("| --- | ---: | ---: | ---: | ---: |");
  for (const [name, samples] of byName) {
    const cpu = samples.map((sample) => sample.cpu);
    console.log(
      `| ${name} | ${samples.length} | ${(cpu.reduce((a, b) => a + b) / cpu.length).toFixed(0)} | ${Math.max(...cpu).toFixed(0)} | ${Math.max(...samples.map(({ mib }) => mib)).toFixed(0)} |`,
    );
  }
}

/** The page as the database has it: the last checkpoint and every change after it. */
async function stored(pageId: string): Promise<Y.Doc> {
  const { rows } = await db.query<{ update: Buffer }>(
    `(SELECT revision, state AS update FROM app.page_state
       WHERE page_id = $1 ORDER BY revision DESC LIMIT 1)
     UNION ALL
     SELECT c.revision, c.yjs_update FROM app.page_change c
      WHERE c.page_id = $1 AND c.revision >
        (SELECT max(revision) FROM app.page_state WHERE page_id = $1)
     ORDER BY revision`,
    [pageId],
  );
  const doc = new Y.Doc();
  for (const { update } of rows) Y.applyUpdate(doc, update);
  return doc;
}

async function measure(): Promise<boolean> {
  const connections = accounts.map(
    (account, n) =>
      new Connection(
        account,
        account.isWriter ? n : -1,
        // The writers come first, so this adds the first reader of each page.
        account.isWriter ||
          (n >= PAGES * WRITERS_PER_PAGE && n < PAGES * (WRITERS_PER_PAGE + 1)),
      ),
  );
  const writers = connections.filter(({ account }) => account.isWriter);
  const opening = performance.now();
  for (let n = 0; n < connections.length; n += OPEN_AT_ONCE) {
    await Promise.all(
      connections.slice(n, n + OPEN_AT_ONCE).map((one) => one.open()),
    );
  }
  const openSeconds = (performance.now() - opening) / 1000;
  await pause(2_000);

  const loop = monitorEventLoopDelay({ resolution: 10 });
  loop.enable();
  isWriting = true;
  const from = Date.now();
  const start = performance.now();
  const counts = await Promise.all(
    writers.map(async (writer, index) => {
      await pause((index * INTERVAL_MS) / writers.length);
      let n = 0;
      for (; performance.now() - start < SECONDS * 1000; n++) {
        writer.write(n);
        const next = start + (index * INTERVAL_MS) / writers.length;
        await pause(next + (n + 1) * INTERVAL_MS - performance.now());
      }
      return n;
    }),
  );
  const to = Date.now();
  const sent = counts.reduce((a, b) => a + b);
  const expected = counts.reduce(
    (sum, count) => sum + count * (CONNECTIONS / PAGES - 1),
    0,
  );
  const atEnd = { acks: acks.length, arrivals: arrivals.length };
  while (
    (acks.length < sent || arrivals.length < expected) &&
    performance.now() - start < (SECONDS + DRAIN_SECONDS) * 1000
  ) {
    await pause(100);
  }
  const drainSeconds = (performance.now() - start) / 1000 - SECONDS;
  loop.disable();
  isWriting = false;

  console.log(
    `${BLOCKS} blocks per page, a change every ${INTERVAL_MS} ms for ${SECONDS} s, ${CONNECTIONS} connections opened in ${openSeconds.toFixed(1)} s`,
  );
  console.log(
    `host load ${loadavg()
      .map((n) => n.toFixed(1))
      .join(
        " ",
      )}, delay of the event loop of this script p99 ${(loop.percentile(99) / 1e6).toFixed(0)} ms\n`,
  );
  console.log("| From input to | Samples | p50 ms | p95 ms | max ms |");
  console.log("| --- | ---: | ---: | ---: | ---: |");
  row("confirmation", acks);
  row("arrival at others", arrivals);
  console.log("\n| Input after s | p50 confirmed ms | p50 arrived ms |");
  console.log("| --- | ---: | ---: |");
  for (let second = 0; second < SECONDS; second += 5) {
    const p50 = (samples: { sent: number; ms: number }[]) =>
      percentile(
        samples
          .filter(({ sent }) => {
            const at = (sent - start) / 1000;
            return at >= second && at < second + 5;
          })
          .map(({ ms }) => ms)
          .sort((a, b) => a - b),
        0.5,
      );
    console.log(`| ${second} | ${p50(acks)} | ${p50(arrivals)} |`);
  }

  const { rows } = await db.query<{ total: number; during: number }>(
    `SELECT count(*)::int AS total,
            count(*) FILTER (WHERE created_at < to_timestamp($2::float8 / 1000))::int AS during
       FROM app.page_change WHERE page_id = ANY($1::uuid[])`,
    [pages, to],
  );
  console.log(
    `\nstored changes per second while writing: ${(rows[0]!.during / SECONDS).toFixed(0)} (input ${(sent / SECONDS).toFixed(0)}), rows ${rows[0]!.total}`,
  );
  console.log(
    `when input ended: ${atEnd.acks}/${sent} confirmed, ${atEnd.arrivals}/${expected} arrived; rest after ${drainSeconds.toFixed(1)} s`,
  );
  usage(from, to);

  let missingStored = 0;
  let different = 0;
  for (const [page, pageId] of pages.entries()) {
    const doc = await stored(pageId);
    const xml = doc.getXmlFragment(FRAGMENT).toString();
    for (const [index, count] of counts.entries()) {
      if (index % PAGES !== page) continue;
      for (let n = 0; n < count; n++) {
        if (!xml.includes(`~${index}n${n}~`)) missingStored++;
      }
    }
    // What a reader got, put together.
    const reader = new Y.Doc();
    const { updates } = connections[PAGES * WRITERS_PER_PAGE + page]!;
    for (const update of updates) Y.applyUpdate(reader, update);
    if (reader.getXmlFragment(FRAGMENT).toString() !== xml) different++;
  }
  console.log(
    `\nconfirmed ${acks.length}/${sent}, arrived ${arrivals.length}/${expected}, missing in the database ${missingStored}, reader documents unlike the database ${different}/${PAGES}, connections closed ${closed.length}`,
  );
  for (const reason of new Set(closed)) console.log(`closed: ${reason}`);
  for (const connection of connections) connection.close();
  return (
    acks.length === sent &&
    arrivals.length === expected &&
    missingStored === 0 &&
    different === 0 &&
    closed.length === 0
  );
}

async function main(): Promise<void> {
  await db.connect();
  try {
    await setup();
    try {
      if (!(await measure())) process.exitCode = 1;
    } finally {
      await cleanUp();
    }
  } finally {
    await db.end();
  }
}

main().then(
  () => process.exit(),
  (error: unknown) => {
    console.error(error);
    process.exit(1);
  },
);
