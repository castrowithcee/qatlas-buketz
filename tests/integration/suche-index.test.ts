import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createStorageKey } from "@/lib/storage";
import {
  accounts,
  addComment,
  addFile,
  addTask,
  home,
  places,
  setUp,
  sql,
  tearDown,
  titles,
  tokens,
  ws,
} from "./suche-daten";
import { psqlConnection } from "./stack";

vi.mock("@/lib/db", async () => import("./psql-db"));

// The index follows every change in its transaction, whatever way the change takes.
beforeAll(setUp);
afterAll(tearDown);

/** What the index says about a workspace, without the order of the rows. */
const state = () =>
  sql(`SELECT md5(string_agg(e::text, ';' ORDER BY kind, object_id)), count(*) FROM app.search_entry e
        WHERE workspace_id IN ('${ws.w1}', '${ws.w2}');`);

describe("a change", () => {
  it("counts from its commit on, and not at all when it is taken back", async () => {
    const id = addTask({ title: "Anfang" });
    const other = psqlConnection("postgres");
    const said = (marker: string) =>
      new Promise<void>((resolve) => {
        other.stdout!.on("data", (chunk) => {
          if (String(chunk).includes(marker)) resolve();
        });
      });
    const changed = said("changed");
    other.stdin!
      .write(`BEGIN; UPDATE app.task SET title = 'Neuer Name' WHERE id = '${id}';
SELECT 'inside ' || count(*) FROM app.search_entry WHERE object_id = '${id}' AND title = 'Neuer Name';
\\echo changed\n`);
    await changed;
    expect(await titles("Anfang")).toEqual(["Anfang"]);
    expect(await titles("=Neuer")).toEqual([]);
    const over = said("over");
    other.stdin!.write("ROLLBACK;\n\\echo over\n");
    await over;
    other.stdin!.end();
    expect(await titles("Anfang")).toEqual(["Anfang"]);
    sql(`UPDATE app.task SET title = 'Neuer Name' WHERE id = '${id}';`);
    expect(await titles("Anfang")).toEqual([]);
    expect(await titles("=Neuer")).toEqual(["Neuer Name"]);
  });

  it("of the text, the comments and the trash is followed", async () => {
    const id = addTask({ title: "Wandel", description: "alphaeins" });
    const comment = addComment(id, "alphazwei");
    expect(await titles("contains:alpha")).toEqual([
      "Wandel",
      "Wandel: alphazwei",
    ]);
    sql(`UPDATE app.task SET description = 'betaeins' WHERE id = '${id}';
UPDATE app.task_comment SET body = 'betazwei', edited_at = now() WHERE id = '${comment}';`);
    expect(await titles("contains:alpha")).toEqual([]);
    expect(await titles("contains:beta")).toEqual([
      "Wandel",
      "Wandel: betazwei",
    ]);
    sql(`UPDATE app.task SET deleted_at = now() WHERE id = '${id}';`);
    expect(await titles("contains:beta")).toEqual([]);
    sql(`UPDATE app.task SET deleted_at = NULL WHERE id = '${id}';`);
    expect(await titles("contains:beta")).toEqual([
      "Wandel",
      "Wandel: betazwei",
    ]);
    sql(
      `UPDATE app.task_comment SET body = '', deleted_at = now() WHERE id = '${comment}';`,
    );
    expect(await titles("contains:beta")).toEqual(["Wandel"]);
    sql(`DELETE FROM app.task WHERE id = '${id}';`);
    expect(await titles("contains:beta")).toEqual([]);
  });

  it("of the place takes the task and its comments along", async () => {
    const id = addTask({ title: "Umzug", in: ["b"] });
    addComment(id, "Umzugskarton");
    const both = ["Umzug", "Umzug: Umzugskarton"];
    expect(await titles("contains:umzug", "viewer")).toEqual([]);
    sql(
      `INSERT INTO app.task_project (task_id, project_id, workspace_id) VALUES ('${id}', '${places.a}', '${ws.w1}');`,
    );
    expect(await titles("contains:umzug", "viewer")).toEqual(both);
    expect(await titles("umzug umzugskarton", "viewer")).toEqual([]);
    expect(
      await titles("contains:umzug", "viewer", { place: [places.a] }),
    ).toEqual(both);
    sql(
      `DELETE FROM app.task_project WHERE task_id = '${id}' AND project_id = '${places.a}';`,
    );
    expect(await titles("contains:umzug", "viewer")).toEqual([]);
    expect(await titles("contains:umzug", "editor")).toEqual(both);
  });

  it("of a file, a project and a teamspace is followed", async () => {
    const id = addFile("Entwurf.pdf");
    sql(`BEGIN;
INSERT INTO app.file_version (file_id, workspace_id, number, name, content_type, size, sha256, storage_key)
  VALUES ('${id}', '${ws.w1}', 2, 'Endfassung.txt', 'text/plain', 0, repeat('0', 64), '${createStorageKey()}');
UPDATE app.file SET version = 2, name = 'Endfassung.txt' WHERE id = '${id}';
COMMIT;
UPDATE app.teamspace SET name = 'Endstation' WHERE id = '${places.t}';
UPDATE app.project SET name = 'Endspurt' WHERE id = '${places.a}';`);
    expect(await titles("contains:end")).toEqual([
      "Endfassung.txt",
      "Endspurt",
      "Endstation",
    ]);
    expect(await titles("text plain")).toEqual(["Endfassung.txt"]);
    expect(await titles("Entwurf | application")).toEqual([]);
  });
});

describe("a file without a released version", () => {
  it("is not found, not even by whoever uploaded it, until its release", async () => {
    const id = addFile("Quarantäne.pdf");
    const set = (to: string) =>
      sql(`UPDATE app.file SET only_for = ${to} WHERE id = '${id}';`);
    expect(await titles("Quarantäne")).toEqual(["Quarantäne.pdf"]);
    set(`'${accounts.editor}'`);
    expect(await titles("Quarantäne")).toEqual([]);
    expect(await titles("Quarantäne", "viewer")).toEqual([]);
    set("NULL");
    expect(await titles("Quarantäne", "viewer")).toEqual(["Quarantäne.pdf"]);
  });
});

describe("the entries", () => {
  it("are what a rebuild makes of the contents", async () => {
    addTask({ title: "In beiden", in: ["a", "b"], byToken: "onlyA" });
    const before = state();
    expect(before).not.toMatch(/\|0$/);
    sql("BEGIN; SELECT app.rebuild_search_index(); COMMIT;");
    expect(state()).toBe(before);
  });

  it("follow the name of a token and go with their project and workspace", async () => {
    const id = addTask({ title: "Vom Agenten", in: ["c"], byToken: "onlyW2" });
    const name = () =>
      sql(`SELECT token_name FROM app.search_entry WHERE object_id = '${id}';`);
    expect(name()).toBe("nur w2");
    sql(
      `UPDATE app.api_token SET name = 'anders' WHERE id = '${tokens.onlyW2}';`,
    );
    expect(name()).toBe("anders");

    addComment(id, "geht mit");
    sql(`DELETE FROM app.task WHERE id IN (SELECT task_id FROM app.task_project WHERE project_id = '${places.c}');
DELETE FROM app.project WHERE id = '${places.c}';`);
    expect(
      sql(
        `SELECT count(*) FROM app.search_entry WHERE workspace_id = '${home("c")}';`,
      ),
    ).toBe("0");

    // A whole workspace with everything in it, whatever goes first.
    const task = addTask({ title: "Alles", in: ["x"], by: "outsider" });
    addComment(task, "weg", "outsider");
    sql(`WITH l AS (INSERT INTO app.label (workspace_id, name, position, color) VALUES ('${ws.other}', 'l', 1, 'red') RETURNING id)
INSERT INTO app.task_label (task_id, label_id, workspace_id) SELECT '${task}', id, '${ws.other}' FROM l;
DELETE FROM app.workspace WHERE id = '${ws.other}';`);
    expect(
      sql(`SELECT count(*) FROM app.search_entry WHERE workspace_id = '${ws.other}';
SELECT count(*) FROM app.search_word WHERE workspace_id = '${ws.other}';`),
    ).toBe("0\n0");
  });
});
