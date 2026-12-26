import { randomBytes } from "node:crypto";
import { afterAll, describe, expect, it } from "vitest";
import { psql, psqlConnection, waitFor } from "./stack";

// The worker of the stack deletes finished jobs, whatever left them.
const run = randomBytes(4).toString("hex");
const sql = (text: string) => psql("postgres", text);
const own = `payload ->> 'run' = '${run}'`;

function insert(type: string, status: string, finished: string, count = 1) {
  sql(
    `INSERT INTO app.job (type, payload, status, attempts, max_attempts, finished_at)
     SELECT '${type}', '{"run": "${run}"}', '${status}', 1, 1, ${finished} FROM generate_series(1, ${count})`,
  );
}

const left = () =>
  sql(
    `SELECT coalesce(string_agg(DISTINCT concat_ws(' ', type, status, finished_at > now() - interval '1 day'), ', '), '')
       FROM app.job WHERE ${own}`,
  );

async function cleanUp() {
  const id = Number(
    psql(
      "buketz_app",
      "INSERT INTO job (type) VALUES ('jobs.cleanup') RETURNING id",
    ),
  );
  const status = await waitFor(
    async () => sql(`SELECT status FROM app.job WHERE id = ${id}`),
    (value) => value === "done" || value === "failed",
    60_000,
    500,
  );
  expect(status).toBe("done");
}

afterAll(() => {
  sql(`DELETE FROM app.job WHERE ${own}`);
});

describe("finished jobs", () => {
  it("go a day after they were done, the others stay", async () => {
    const old = "now() - interval '25 hours'";
    // More than one block.
    insert("notifications.deliver", "done", old, 6000);
    insert("webhooks.deliver", "done", old);
    insert("notifications.push", "done", old);
    insert(`unknown.${run}`, "done", old);
    insert("page_content", "done", "now() - interval '23 hours'");
    insert("webhooks.deliver", "failed", old);
    // attempts = max_attempts keeps the worker's hands off a waiting job.
    insert("files.read", "queued", "NULL");

    await cleanUp();
    expect(left()).toBe(
      "files.read queued, page_content done t, webhooks.deliver failed f",
    );
  });

  it("are left to another worker that deletes them at the same time", async () => {
    insert(`held.${run}`, "done", "now() - interval '2 days'");
    insert(`free.${run}`, "done", "now() - interval '2 days'");
    const count = (type: string) =>
      sql(`SELECT count(*) FROM app.job WHERE type = '${type}.${run}'`);

    const other = psqlConnection("postgres");
    try {
      const locked = new Promise<void>((resolve) =>
        other.stdout!.on("data", (data) => {
          if (String(data).includes("locked")) resolve();
        }),
      );
      other.stdin!.write(
        `BEGIN; SELECT 'locked' FROM app.job WHERE type = 'held.${run}' FOR UPDATE;\n`,
      );
      await locked;
      await cleanUp();
      expect([count("held"), count("free")]).toEqual(["1", "0"]);
    } finally {
      other.stdin!.end("ROLLBACK;\n");
      await new Promise((resolve) => other.once("close", resolve));
    }

    await cleanUp();
    expect(count("held")).toBe("0");
  });
});
