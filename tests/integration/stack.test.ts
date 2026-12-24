import { describe, expect, it } from "vitest";
import { baseUrl, compose, psql, startWorker, waitFor } from "./stack";

async function health(): Promise<{
  status: number;
  body: Record<string, unknown>;
}> {
  const response = await fetch(`${baseUrl}/api/health`, { cache: "no-store" });
  return { status: response.status, body: await response.json() };
}

describe("compose stack", () => {
  it("has applied the migrations", () => {
    const versions = psql(
      "postgres",
      "SELECT string_agg(version, ',' ORDER BY installed_rank) FROM public.flyway_schema_history WHERE success",
    );
    expect(versions.split(",")).toEqual(
      expect.arrayContaining(["1", "2", "3", "4", "5", "6", "7", "8", "9"]),
    );
    expect(
      psql("buketz_app", "SELECT to_regclass('app.job') IS NOT NULL"),
    ).toBe("t");
    expect(
      psql(
        "buketz_app",
        "SELECT to_regclass('app.worker_heartbeat') IS NOT NULL",
      ),
    ).toBe("t");
    for (const table of [
      "auth_user",
      "auth_session",
      "instance_admin",
      "invitation",
    ]) {
      expect(
        psql("buketz_app", `SELECT to_regclass('app.${table}') IS NOT NULL`),
      ).toBe("t");
    }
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
      body: {
        status: "ok",
        db: "ok",
        worker: "ok",
        version: expect.any(String),
        oldestDueJobSeconds: expect.any(Number),
        failedJobs: expect.any(Number),
        virusScan: "ok",
      },
    });

    compose(["stop", "worker"]);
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
        version: expect.any(String),
        oldestDueJobSeconds: expect.any(Number),
        failedJobs: expect.any(Number),
        virusScan: "ok",
      });
    } finally {
      await startWorker();
    }

    const recovered = await waitFor(
      health,
      (value) => value.status === 200,
      60_000,
    );
    expect(recovered.status).toBe(200);
  });
});
