import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { resolve } from "node:path";
import {
  MessageChannel,
  receiveMessageOnPort,
  Worker,
} from "node:worker_threads";

// Settings: QONE_TEST_URL (published app port, default from compose.override.example.yaml;
// must equal PUBLIC_URL of the stack) and QONE_COMPOSE_PROJECT (compose project name of the
// stack under test, optional).
export const baseUrl = process.env.QONE_TEST_URL ?? "http://127.0.0.1:27010";
const project = process.env.QONE_COMPOSE_PROJECT;

function docker(args: string[], options: { input?: string } = {}): string {
  return execFileSync("docker", args, {
    encoding: "utf8",
    input: options.input,
    // The list of all server actions of the build alone is more than the usual megabyte.
    maxBuffer: 32 * 1024 * 1024,
    stdio: [options.input === undefined ? "ignore" : "pipe", "pipe", "pipe"],
  });
}

export function compose(
  args: string[],
  options: { input?: string } = {},
): string {
  const prefix = project ? ["-p", project] : [];
  return docker(["compose", ...prefix, ...args], options);
}

// "docker compose exec" takes several times as long to start as "docker exec", and the tests make
// thousands of calls. No test recreates the database container of the stack under test.
let dbContainer: string | undefined;
function inDatabase(role: "postgres" | "buketz_app", command: string) {
  dbContainer ??= compose(["ps", "-q", "db"]).trim();
  const password = role === "buketz_app" ? 'PGPASSWORD="$APP_PASSWORD" ' : "";
  // Like the connections of the app: once the statistics know a table that some other test has filled,
  // compiling a query for the policies takes far longer than running it.
  return [
    "exec",
    "-i",
    dbContainer,
    "sh",
    "-c",
    `PGOPTIONS="-c jit=off" ${password}psql -h 127.0.0.1 -U ${role} -d "$POSTGRES_DB" -tAq ${command}`,
  ];
}

/**
 * Gives the next call a session like a new one. What it has counted goes to the statistics, which the end of a
 * session would do as well.
 */
export const RESET_SESSION = [
  "ROLLBACK",
  "SELECT pg_stat_force_next_flush()",
  "DISCARD ALL",
];

let askDatabase:
  ((question: object) => { text: string; error?: string }) | undefined;
function databaseThread() {
  const { port1, port2 } = new MessageChannel();
  const answered = new Int32Array(new SharedArrayBuffer(4));
  const scriptArgs = {
    postgres: inDatabase("postgres", "-f - 2>&1"),
    buketz_app: inDatabase("buketz_app", "-f - 2>&1"),
  };
  new Worker(resolve("tests/integration/database-thread.mjs"), {
    workerData: {
      port: port2,
      answered,
      container: dbContainer,
      database: docker([
        "exec",
        dbContainer!,
        "printenv",
        "POSTGRES_DB",
      ]).trim(),
      reset: RESET_SESSION,
      scriptArgs,
    },
    transferList: [port2],
  }).unref();
  port1.unref();
  return (question: object) => {
    Atomics.store(answered, 0, 0);
    port1.postMessage(question);
    // The time limit of a test does not reach this process while it waits here.
    if (Atomics.wait(answered, 0, 0, 300_000) === "timed-out") {
      askDatabase = undefined;
      throw new Error(
        "The database gave no answer, or a script left a quote open",
      );
    }
    return receiveMessageOnPort(port1)!.message;
  };
}

/**
 * One call, one transaction, and a session without anything of the calls before. Blocks this process until the
 * answer is there. Throws what the database refuses.
 */
export function psql(role: "postgres" | "buketz_app", sql: string): string {
  return answerOf({ role, sql });
}

function answerOf(question: object): string {
  askDatabase ??= databaseThread();
  const { text, error } = askDatabase(question);
  if (error !== undefined) throw new Error(error);
  return text;
}

export async function waitFor<T>(
  read: () => Promise<T>,
  done: (value: T) => boolean,
  timeoutMs: number,
  intervalMs = 200,
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    try {
      const value = await read();
      if (done(value) || Date.now() > deadline) return value;
    } catch (error) {
      // A server that is still starting refuses connections.
      if (Date.now() > deadline) throw error;
    }
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }
}

const workerState = () =>
  compose(["ps", "-a", "--format", "{{.State}}", "worker"]).trim();

/** Kills the worker in the middle of whatever it does, like a crash. startWorker brings it back. */
export async function killWorker(): Promise<void> {
  compose(["kill", "worker"]);
  // "compose start" does nothing for a container that still counts as running.
  const state = await waitFor(
    async () => workerState(),
    (value) => value !== "running",
    30_000,
    100,
  );
  if (state === "running") throw new Error("The killed worker still runs");
}

/**
 * Starts the stopped worker and waits until it does jobs again. Otherwise fails here and tells why:
 * without it every later test that needs the worker would run into its own time limit.
 */
export async function startWorker(): Promise<void> {
  const since = psql("postgres", "SELECT now()");
  const beats = async () =>
    psql(
      "postgres",
      `SELECT count(*) FROM app.worker_heartbeat WHERE beat_at > '${since}'`,
    ) !== "0";
  let isAlive = false;
  for (let attempt = 0; attempt < 3 && !isAlive; attempt++) {
    compose(["start", "worker"]);
    isAlive = await waitFor(beats, Boolean, 20_000, 200);
  }
  // The first in the queue, so it only waits for the job that is running.
  const probe = psql(
    "postgres",
    "INSERT INTO app.job (type, run_at) VALUES ('idempotency.cleanup', 'epoch') RETURNING id",
  );
  const works =
    isAlive &&
    (await waitFor(
      async () =>
        psql("postgres", `SELECT status FROM app.job WHERE id = ${probe}`) ===
        "done",
      Boolean,
      60_000,
      200,
    ));
  if (works) return;
  throw new Error(
    [
      `The worker is ${isAlive ? "alive, but does no jobs" : "not back"}, its container is ${workerState()}`,
      compose(["logs", "--no-color", "--timestamps", "--tail", "40", "worker"]),
      psql(
        "postgres",
        `SELECT pid, client_addr, state, wait_event_type, wait_event, xact_start, pg_blocking_pids(pid),
                left(regexp_replace(query, '\s+', ' ', 'g'), 200)
           FROM pg_stat_activity
          WHERE xact_start IS NOT NULL AND pid <> pg_backend_pid()`,
      ),
      psql(
        "postgres",
        "SELECT id, type, attempts, locked_at FROM app.job WHERE status = 'running'",
      ),
    ].join("\n"),
  );
}

/** Waits until the worker has scanned every file of the workspace, only then others see them. */
export async function filesScanned(workspaceId: string): Promise<void> {
  const pending = await waitFor(
    async () =>
      psql(
        "postgres",
        `SELECT count(*) FROM app.file_version WHERE workspace_id = '${workspaceId}' AND scan_state = 'pending'`,
      ),
    (count) => count === "0",
    60_000,
    200,
  );
  if (pending !== "0") throw new Error("The virus scan did not finish");
}

// Runs a multi-statement script in ONE database session (one connection), as the role, and returns
// stdout and stderr together. Statement errors do not abort the script, so a test can see them.
export function psqlSession(
  role: "postgres" | "buketz_app",
  sql: string,
): string {
  return answerOf({ role, script: sql });
}

// A long-lived psql session, by default of the runtime role, for tests that run domain operations:
// the statements of one transaction must share one connection. Same way into the container as psql().
export function psqlConnection(
  role: "postgres" | "buketz_app" = "buketz_app",
): ChildProcess {
  return spawn("docker", inDatabase(role, "2>&1"), {
    stdio: ["pipe", "pipe", "ignore"],
  });
}

/** One database session whose statements run one after the other, each with its output. */
export function databaseSession() {
  const proc = psqlConnection("postgres");
  let out = "";
  proc.stdout!.setEncoding("utf8").on("data", (chunk) => (out += chunk));
  return {
    async run(sql: string): Promise<string> {
      const from = out.length;
      const end = `@@${randomUUID()}@@`;
      proc.stdin!.write(`${sql}\n\\echo ${end}\n`);
      await waitFor(
        async () => out,
        (text) => text.includes(end),
        30_000,
        50,
      );
      if (!out.includes(end)) throw new Error(`No answer to: ${sql}`);
      return out.slice(from, out.indexOf(end)).trim();
    },
    // Resolves once its locks are gone. The calls of psql() block this process, so a session that is
    // still to be closed would keep them waiting for ever.
    async end() {
      const closed = once(proc, "close");
      proc.stdin!.end();
      await closed;
    },
  };
}

/** Waits until the statement with this marker waits for a lock, then "1". */
export const isWaiting = (marker: string) =>
  waitFor(
    async () =>
      psql(
        "postgres",
        `SELECT count(*) FROM pg_stat_activity
          WHERE wait_event_type = 'Lock' AND query LIKE '%${marker}%' AND pid <> pg_backend_pid()`,
      ),
    (count) => count === "1",
    20_000,
    100,
  );

/** The S3 server of compose.ci.yaml, seen from this process and from inside the stack. */
export function s3TestServer() {
  const required = (name: string): string => {
    const value = process.env[name];
    if (!value) {
      throw new Error(
        `${name} is missing: the S3 tests need the server of compose.ci.yaml (COMPOSE_FILE and CI_S3_* as in .github/scripts/prepare-stack.sh)`,
      );
    }
    return value;
  };
  return {
    url: `http://127.0.0.1:${process.env.CI_S3_PORT ?? "7070"}`,
    internalUrl: "http://s3:7070",
    bucket: process.env.CI_S3_BUCKET ?? "qatlas-one-ci",
    accessKeyId: required("CI_S3_ACCESS_KEY_ID"),
    secretAccessKey: required("CI_S3_SECRET_ACCESS_KEY"),
  };
}
