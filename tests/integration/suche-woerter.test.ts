import { setTimeout as sleep } from "node:timers/promises";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  addPage,
  addTask,
  openSession,
  setUp,
  sql,
  tearDown,
  titles,
  ws,
} from "./suche-daten";
import { waitFor } from "./stack";

vi.mock("@/lib/db", async () => import("./psql-db"));

// app.search_word loses the words that no object holds any more.

beforeAll(setUp);
afterAll(tearDown);

const known = (word: string, workspace = ws.w1) =>
  sql(
    `SELECT count(*) > 0 FROM app.search_word WHERE word = '${word}' AND workspace_id = '${workspace}';`,
  ) === "t";
/** Lets the worker look at all words now. */
const clear = async () => {
  sql(
    "UPDATE app.search_word_round SET workspace_id = DEFAULT, word = DEFAULT, due_at = now();",
  );
  const over = await waitFor(
    async () => sql("SELECT due_at > now() FROM app.search_word_round;"),
    (done) => done === "t",
    60_000,
    100,
  );
  expect(over).toBe("t");
};
const remove = (table: "task" | "page", id: string) =>
  sql(`DELETE FROM app.${table} WHERE id = '${id}';`);

describe("the worker", () => {
  it("removes a word with the last object that holds it", async () => {
    const first = addTask({ title: "Einhornfarm" });
    const second = addTask({ title: "Notiz", description: "zur Einhornfarm" });
    const trashed = addTask({ title: "Drachenhort", deleted: true });
    const page = addPage({ title: "Greifennest" });
    const elsewhere = addTask({ title: "Greifennest", in: ["c"] });

    remove("task", first);
    remove("page", page);
    await clear();
    expect(known("einhornfarm")).toBe(true);
    expect(known("drachenhort")).toBe(true);
    expect(known("greifennest")).toBe(false);
    expect(known("greifennest", ws.w2)).toBe(true);
    expect(await titles("Einhornfram")).toEqual(["Notiz"]);
    expect(await titles("contains:reifennes")).toEqual(["Greifennest"]);

    for (const id of [second, trashed, elsewhere]) remove("task", id);
    await clear();
    expect(known("einhornfarm")).toBe(false);
    expect(known("drachenhort")).toBe(false);
    expect(known("greifennest", ws.w2)).toBe(false);
  });
});

describe("a task written at the same time", () => {
  /** Only for the transaction that says it, so that the worker does not take part. */
  const startAt = (word: string) =>
    `BEGIN; UPDATE app.search_word_round SET workspace_id = '${ws.w1}', word = '${word.slice(0, -1)}', due_at = now();`;
  const END =
    "UPDATE app.search_word_round SET due_at = now() + interval '1 hour'; COMMIT;";
  const STEP = "SELECT app.remove_unused_words();";
  // An autovacuum of the table may be in the way for a moment.
  const removed = (step: ReturnType<typeof openSession>) =>
    waitFor(
      () => step.run(STEP),
      (more) => more === "t",
      10_000,
      100,
    );
  const rename = (id: string, title: string) =>
    `UPDATE app.task SET title = '${title}' WHERE id = '${id}';`;

  it("keeps its word when it comes after the removal", async () => {
    remove("task", addTask({ title: "Phönixfeder" }));
    const id = addTask({ title: "Leer" });
    const step = openSession();
    const other = openSession();
    await other.run("SELECT 1;");
    await step.run(startAt("phönixfeder"));
    expect(await removed(step)).toBe("t");
    let done = false;
    const written = other
      .run(rename(id, "Phönixfeder"))
      .then(() => (done = true));
    await sleep(500);
    expect(done).toBe(false);
    await step.run(END);
    await written;
    expect(await titles("Phönixfedre")).toEqual(["Phönixfeder"]);
    expect(await titles("contains:hönixfede")).toEqual(["Phönixfeder"]);
    step.close();
    other.close();
  });

  it("keeps its word when it is not committed yet, and nobody has to wait", async () => {
    remove("task", addTask({ title: "Kobolzschule" }));
    const id = addTask({ title: "Leer" });
    const step = openSession();
    const other = openSession();
    await other.run(`BEGIN; ${rename(id, "Kobolzschule")}`);
    await step.run(startAt("kobolzschule"));
    expect(await step.run(STEP)).toBe("f");
    // This would wait for a waiting step.
    sql(
      `SET statement_timeout = '5s'; ${rename(addTask({ title: "x" }), "y")}`,
    );
    await other.run("COMMIT;");
    expect(await removed(step)).toBe("t");
    await step.run(END);
    expect(await titles("Kobolzschuel")).toEqual(["Kobolzschule"]);
    step.close();
    other.close();
  });
});
