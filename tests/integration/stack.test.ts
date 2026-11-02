import { execFileSync } from "node:child_process";
import { describe, expect, it } from "vitest";

// Settings: BUKETZ_TEST_URL (published app port, default from compose.override.example.yaml)
// and BUKETZ_COMPOSE_PROJECT (compose project name of the stack under test, optional).
const baseUrl = process.env.BUKETZ_TEST_URL ?? "http://127.0.0.1:27010";
const project = process.env.BUKETZ_COMPOSE_PROJECT;

function compose(...args: string[]): string {
  const prefix = project ? ["-p", project] : [];
  return execFileSync("docker", ["compose", ...prefix, ...args], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
}

// Runs inside the db container; passwords stay in its environment and never reach this process.
function psql(role: "postgres" | "buketz_app", sql: string): string {
  const password = role === "buketz_app" ? 'PGPASSWORD="$APP_PASSWORD" ' : "";
  return compose(
    "exec",
    "-T",
    "db",
    "sh",
    "-c",
    `${password}psql -h 127.0.0.1 -U ${role} -d "$POSTGRES_DB" -tAq -c "$1"`,
    "sh",
    sql,
  ).trim();
}

async function health(): Promise<{
  status: number;
  body: Record<string, string>;
}> {
  const response = await fetch(`${baseUrl}/api/health`, { cache: "no-store" });
  return { status: response.status, body: await response.json() };
}

async function waitFor<T>(
  read: () => Promise<T>,
  done: (value: T) => boolean,
  timeoutMs: number,
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await read();
    if (done(value) || Date.now() > deadline) return value;
    await new Promise((resolve) => setTimeout(resolve, 2000));
  }
}

describe("compose stack", () => {
  it("has applied the migrations", () => {
    const versions = psql(
      "postgres",
      "SELECT string_agg(version, ',' ORDER BY installed_rank) FROM public.flyway_schema_history WHERE success",
    );
    expect(versions.split(",")).toEqual(expect.arrayContaining(["1", "2"]));
    expect(
      psql("buketz_app", "SELECT to_regclass('app.job') IS NOT NULL"),
    ).toBe("t");
    expect(
      psql(
        "buketz_app",
        "SELECT to_regclass('app.worker_heartbeat') IS NOT NULL",
      ),
    ).toBe("t");
  });

  it("runs the app role without superuser and without BYPASSRLS", () => {
    expect(
      psql(
        "postgres",
        "SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = 'buketz_app'",
      ),
    ).toBe("f|f");
  });

  it("processes a queued job through the worker", async () => {
    const id = psql(
      "buketz_app",
      "INSERT INTO job (type) VALUES ('noop') RETURNING id",
    ).split("\n")[0];
    const status = await waitFor(
      async () =>
        psql("buketz_app", `SELECT status FROM job WHERE id = ${Number(id)}`),
      (value) => value === "done",
      30_000,
    );
    expect(status).toBe("done");
  });

  it("reports health, and an error while the worker is stopped", async () => {
    const running = await waitFor(
      health,
      (value) => value.status === 200,
      60_000,
    );
    expect(running).toEqual({
      status: 200,
      body: { status: "ok", db: "ok", worker: "ok" },
    });

    compose("stop", "worker");
    try {
      // The worker removes its heartbeat on a clean stop; a crash is covered by the 30 s age limit.
      const stopped = await waitFor(
        health,
        (value) => value.status === 503,
        60_000,
      );
      expect(stopped.status).toBe(503);
      expect(stopped.body).toEqual({
        status: "error",
        db: "ok",
        worker: "error",
      });
    } finally {
      compose("start", "worker");
    }

    const recovered = await waitFor(
      health,
      (value) => value.status === 200,
      60_000,
    );
    expect(recovered.status).toBe(200);
  });
});
