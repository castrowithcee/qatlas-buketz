import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { Duplex } from "node:stream";
import { workerData } from "node:worker_threads";
import pg from "pg";

// Answers psql() and psqlSession() of stack.ts, which wait for it: connections that stay open instead of a new
// process with every call. The stack publishes no port of the database, so they go through its container.

const { port, answered, container, database, reset, scriptArgs } = workerData;
const clients = new Map();
const scripts = new Map();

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
    for (const statement of reset) {
      await client.query(statement).catch(() => {});
    }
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

function openScript(role) {
  const psql = spawn("docker", scriptArgs[role], {
    stdio: ["pipe", "pipe", "ignore"],
  });
  const script = { psql, output: "", look: () => {} };
  psql.stdout.setEncoding("utf8").on("data", (text) => {
    script.output += text;
    script.look();
  });
  psql.on("close", () => {
    scripts.delete(role);
    script.look(true);
  });
  psql.stdin.on("error", () => {});
  scripts.set(role, script);
  return script;
}

/** Runs the statements of a script in psql itself, which knows more than the driver, and goes on after an error. */
function answerScript({ role, script: sql }) {
  const script = scripts.get(role) ?? openScript(role);
  const end = `@@${randomUUID()}@@`;
  const ready = `@@${randomUUID()}@@`;
  script.output = "";
  return new Promise((resolve) => {
    script.look = (isClosed = false) => {
      const { output } = script;
      // Only then no lock of this one is left.
      if (output.includes(`${ready}\n`)) {
        resolve({ text: output.slice(0, output.indexOf(end)).trim() });
      } else if (isClosed) {
        resolve({ error: `psql has ended: ${output}` });
      }
    };
    // Its last statement may lack the semicolon.
    script.psql.stdin.write(
      `${sql}\n;\n\\echo ${end}\n${reset.join(";\n")};\n\\echo ${ready}\n`,
    );
  });
}

port.on("message", async (question) => {
  port.postMessage(
    await ("script" in question ? answerScript : answer)(question).catch(
      (error) => ({ error: worded(error) }),
    ),
  );
  Atomics.store(answered, 0, 1);
  Atomics.notify(answered, 0);
});
