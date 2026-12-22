import { randomBytes } from "node:crypto";
import { afterAll, describe, expect, it } from "vitest";
import { baseUrl, compose, psql, waitFor } from "./stack";

// What the operator reads: a log line per API error and the job backlog at /api/health.
const run = randomBytes(4).toString("hex");
const marker = `leak-${run}`;
const type = `betrieb.${run}`;
const sql = (text: string) => psql("postgres", text);

async function health() {
  const response = await fetch(new URL("/api/health", baseUrl), {
    cache: "no-store",
  });
  return { code: response.status, ...(await response.json()) };
}

// attempts = max_attempts keeps the worker's hands off a waiting job.
const insert = (status: string, runAt: string) =>
  sql(
    `INSERT INTO app.job (type, status, attempts, max_attempts, run_at)
     VALUES ('${type}', '${status}', 1, 1, ${runAt})`,
  );

afterAll(() => {
  sql(`DELETE FROM app.job WHERE type = '${type}'`);
});

describe("job backlog at /api/health", () => {
  it("counts due waiting jobs and failed ones, and stays 200", async () => {
    const before = await health();
    insert("queued", "now() + interval '1000 days'");
    const later = await health();
    expect(later.oldestDueJobSeconds).toBeGreaterThanOrEqual(0);

    insert("queued", "now() - interval '1 day'");
    insert("failed", "now()");
    insert("failed", "now()");
    const after = await health();
    expect(after.code).toBe(200);
    expect(after.status).toBe("ok");
    expect(after.oldestDueJobSeconds).toBeGreaterThanOrEqual(86_400);
    expect(after.failedJobs).toBeGreaterThanOrEqual(before.failedJobs + 2);
  });
});

describe("API error log", () => {
  it("names the route pattern and code, nothing from the request", async () => {
    const response = await fetch(
      new URL(`/api/v1/projects/${marker}/tasks?q=${marker}`, baseUrl),
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${marker}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ title: marker }),
      },
    );
    expect(response.status).toBe(401);
    const logs = await waitFor(
      async () => compose(["logs", "--no-color", "--no-log-prefix", "app"]),
      (text) => text.includes('"/api/v1/projects/{projectId}/tasks"'),
      20_000,
    );
    const lines = logs
      .split("\n")
      .filter((line) =>
        line.includes('"route":"/api/v1/projects/{projectId}/tasks"'),
      )
      .map((line) => JSON.parse(line));
    expect(lines).toContainEqual(
      expect.objectContaining({
        level: "info",
        message: "api error response",
        method: "POST",
        status: 401,
        code: "unauthenticated",
      }),
    );
    expect(logs).not.toContain(marker);
  });
});
