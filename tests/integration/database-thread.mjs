import { spawn } from "node:child_process";
import { Duplex } from "node:stream";
import { workerData } from "node:worker_threads";
import pg from "pg";

// Answers psql() of stack.ts, which waits for it: a connection that stays open instead of a new process with
// every call. The stack publishes no port of the database, so the connection goes through its container.

const { port, answered, container, database } = workerData;
const clients = new Map();

/** As PostgreSQL writes them, like psql does. */
const types = { getTypeParser: () => (text) => text };

async function connect(role) {
  const tunnel = spawn(
    "docker",
    ["exec", "-i", container, "nc", "127.0.0.1", "5432"],
    { stdio: ["pipe", "pipe", "ignore"] },
  );
  const stream = Duplex.from({
    writable: tunnel.stdin,
    readable: tunnel.stdout,
  });
  // The tunnel is connected from the start, what the driver writes waits in the pipe.
  stream.connect = () => process.nextTick(() => stream.emit("connect"));
  stream.setNoDelay = stream.ref = stream.unref = () => stream;
  const client = new pg.Client({
    user: role,
    database,
    stream: () => stream,
    // Like the connections of the app: once the statistics know a table that some other test has filled,
    // compiling a query for the policies takes far longer than running it.
    options: "-c jit=off",
  });
  const forget = () => {
    if (clients.get(role) === client) clients.delete(role);
    tunnel.kill();
  };
  client.on("error", forget);
  client.on("end", forget);
  await client.connect();
  clients.set(role, client);
  return client;
}

async function answer({ role, sql }) {
  const client = clients.get(role) ?? (await connect(role));
  try {
    const results = [
      await client.query({ text: sql, rowMode: "array", types }),
    ].flat();
    return {
      text: results
        .flatMap(({ rows }) => rows.map((row) => row.join("|")))
        .join("\n")
        .trim(),
    };
  } finally {
    // The next call finds a session like a new one, and no lock of this one is left.
    await client.query("ROLLBACK").catch(() => {});
    await client.query("DISCARD ALL").catch(() => {});
  }
}

/** Worded like the message of psql. */
const worded = (error) =>
  [
    `${error.severity ?? "ERROR"}:  ${error.message}`,
    error.detail && `DETAIL:  ${error.detail}`,
    error.hint && `HINT:  ${error.hint}`,
    error.where && `CONTEXT:  ${error.where}`,
  ]
    .filter(Boolean)
    .join("\n");

port.on("message", async (question) => {
  port.postMessage(
    await answer(question).catch((error) => ({ error: worded(error) })),
  );
  Atomics.store(answered, 0, 1);
  Atomics.notify(answered, 0);
});
