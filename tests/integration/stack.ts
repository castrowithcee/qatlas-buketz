import { execFileSync, spawn, type ChildProcess } from "node:child_process";

// Settings: BUKETZ_TEST_URL (published app port, default from compose.override.example.yaml;
// must equal PUBLIC_URL of the stack) and BUKETZ_COMPOSE_PROJECT (compose project name of the
// stack under test, optional).
export const baseUrl = process.env.BUKETZ_TEST_URL ?? "http://127.0.0.1:27010";
const project = process.env.BUKETZ_COMPOSE_PROJECT;

export function compose(
  args: string[],
  options: { input?: string } = {},
): string {
  const prefix = project ? ["-p", project] : [];
  return execFileSync("docker", ["compose", ...prefix, ...args], {
    encoding: "utf8",
    input: options.input,
    stdio: [options.input === undefined ? "ignore" : "pipe", "pipe", "pipe"],
  });
}

// Runs inside the db container; passwords stay in its environment and never reach this process.
export function psql(role: "postgres" | "buketz_app", sql: string): string {
  const password = role === "buketz_app" ? 'PGPASSWORD="$APP_PASSWORD" ' : "";
  return compose([
    "exec",
    "-T",
    "db",
    "sh",
    "-c",
    `${password}psql -h 127.0.0.1 -U ${role} -d "$POSTGRES_DB" -tAq -c "$1"`,
    "sh",
    sql,
  ]).trim();
}

export async function waitFor<T>(
  read: () => Promise<T>,
  done: (value: T) => boolean,
  timeoutMs: number,
  intervalMs = 2000,
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    try {
      const value = await read();
      if (done(value) || Date.now() > deadline) return value;
    } catch (error) {
      // A pooled keep-alive socket the server closed meanwhile fails once ("other side closed").
      if (Date.now() > deadline) throw error;
    }
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }
}

// Runs a multi-statement script in ONE database session (one connection), as the role, and returns
// stdout and stderr together. Statement errors do not abort the script, so a test can see them.
export function psqlSession(
  role: "postgres" | "buketz_app",
  sql: string,
): string {
  const password = role === "buketz_app" ? 'PGPASSWORD="$APP_PASSWORD" ' : "";
  return compose(
    [
      "exec",
      "-T",
      "db",
      "sh",
      "-c",
      `${password}psql -h 127.0.0.1 -U ${role} -d "$POSTGRES_DB" -tAq -f - 2>&1`,
    ],
    { input: sql },
  ).trim();
}

// A long-lived psql session, by default of the runtime role, for tests that run domain operations:
// the statements of one transaction must share one connection. Same way into the container as psql().
export function psqlConnection(
  role: "postgres" | "buketz_app" = "buketz_app",
): ChildProcess {
  const password = role === "buketz_app" ? 'PGPASSWORD="$APP_PASSWORD" ' : "";
  const prefix = project ? ["-p", project] : [];
  return spawn(
    "docker",
    [
      "compose",
      ...prefix,
      "exec",
      "-T",
      "db",
      "sh",
      "-c",
      `${password}psql -h 127.0.0.1 -U ${role} -d "$POSTGRES_DB" -tAq 2>&1`,
    ],
    { stdio: ["pipe", "pipe", "ignore"] },
  );
}

/** The S3 server of compose.ci.yaml, seen from this process and from inside the stack. */
export function s3TestServer() {
  const required = (name: string): string => {
    const value = process.env[name];
    if (!value) {
      throw new Error(
        `${name} is missing: the S3 tests need the server of compose.ci.yaml (COMPOSE_FILE and CI_S3_* as in .github/actions/full-check)`,
      );
    }
    return value;
  };
  return {
    url: `http://127.0.0.1:${process.env.CI_S3_PORT ?? "7070"}`,
    internalUrl: "http://s3:7070",
    bucket: process.env.CI_S3_BUCKET ?? "buketz-ci",
    accessKeyId: required("CI_S3_ACCESS_KEY_ID"),
    secretAccessKey: required("CI_S3_SECRET_ACCESS_KEY"),
  };
}
