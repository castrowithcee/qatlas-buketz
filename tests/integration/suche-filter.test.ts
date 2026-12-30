import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  accounts,
  addComment,
  addFile,
  addTask,
  as,
  find,
  places,
  setUp,
  sql,
  tearDown,
  titles,
  ws,
} from "./suche-daten";
import { search, SEARCH_MAX_COUNT, type SearchFilter } from "@/lib/search";

vi.mock("@/lib/db", async () => import("./psql-db"));

// Filters, numbers and the list without a text.
const label = { red: "", blue: "" };
let done = "";
let first = "";

beforeAll(() => {
  setUp();
  first = addTask({
    title: "Sache eins",
    description: "Probe",
    changedAt: "2026-01-10T00:00:00Z",
  });
  const second = addTask({
    title: "Sache zwei",
    in: ["c"],
    by: "outsider",
    changedAt: "2026-01-10T23:59:59.999Z",
  });
  const third = addTask({
    title: "Probe drei",
    description: "Sache",
    in: ["b"],
    changedAt: "2026-01-11T00:00:00Z",
  });
  addComment(first, "Sache besprochen");
  addFile("Sache.pdf");
  const [red, blue, status] = sql(`
WITH l AS (INSERT INTO app.label (workspace_id, name, position, color) VALUES
  ('${ws.w1}', 'rot', 1, 'red'), ('${ws.w1}', 'blau', 2, 'blue') RETURNING id, position)
SELECT id FROM l ORDER BY position;
SELECT id FROM app.task_status WHERE workspace_id = '${ws.w1}' AND is_default_done;`).split(
    "\n",
  );
  label.red = red!;
  label.blue = blue!;
  done = status!;
  sql(`INSERT INTO app.task_label (task_id, label_id, workspace_id) VALUES
  ('${first}', '${label.red}', '${ws.w1}'), ('${third}', '${label.blue}', '${ws.w1}'), ('${third}', '${label.red}', '${ws.w1}');
BEGIN;
SET LOCAL session_replication_role = replica;
UPDATE app.task SET status_id = '${done}' WHERE id = '${third}';
SET LOCAL session_replication_role = origin;
SELECT app.search_index('task', ARRAY['${third}', '${second}']::uuid[]);
COMMIT;`);
});
afterAll(tearDown);

const eins = "Sache eins";
const zwei = "Sache zwei";
const drei = "Probe drei";
const note = "Sache eins: Sache besprochen";
const file = "Sache.pdf";

describe("filters", () => {
  it.each<[string, () => SearchFilter, string[]]>([
    ["none", () => ({}), [drei, eins, zwei, note, file]],
    ["workspace", () => ({ workspace: [ws.w2] }), [zwei]],
    [
      "workspaces",
      () => ({ workspace: [ws.w1, ws.w2] }),
      [drei, eins, zwei, note, file],
    ],
    ["place", () => ({ place: [places.b, places.c] }), [drei, zwei]],
    ["kind", () => ({ kind: ["comment", "file"] }), [note, file]],
    ["person", () => ({ person: [accounts.outsider] }), [zwei]],
    ["status", () => ({ status: [done] }), [drei]],
    ["label", () => ({ label: [label.blue] }), [drei]],
    ["labels", () => ({ label: [label.blue, label.red] }), [drei, eins]],
    [
      "one day",
      () => ({ from: "2026-01-10", until: "2026-01-10" }),
      [eins, zwei],
    ],
    ["from", () => ({ from: "2026-01-11", until: "2026-02-01" }), [drei]],
    ["title only", () => ({ titleOnly: true }), [eins, zwei, file]],
    ["several", () => ({ label: [label.red], place: [places.a] }), [eins]],
    ["no value", () => ({ label: [] }), []],
  ])("by %s", async (_, filter, expected) => {
    expect(await titles("Sache", "editor", filter())).toEqual(
      [...expected].sort(),
    );
    // Without a text they are the same.
    const all = await titles("", "editor", filter());
    expect(all).toEqual(
      expect.arrayContaining(filter().titleOnly ? [] : expected),
    );
    if (expected.length === 0) expect(all).toEqual([]);
  });

  it("only in the title takes the whole language there", async () => {
    const only = (text: string) => titles(text, "editor", { titleOnly: true });
    expect(await only("Sache !Probe")).toEqual([eins, zwei, file].sort());
    expect(await only('"Sache eins"')).toEqual([eins]);
    expect(await only('"eins Probe"')).toEqual([]);
    expect(await only("contains:besproch")).toEqual([]);
    expect(await only("contains:ach !contains:pdf")).toEqual([eins, zwei]);
    expect(await only("Porbe")).toEqual([drei]);
    expect(await only("eins | !Sache | =zwei")).toEqual(
      expect.arrayContaining([eins, zwei, drei]),
    );
  });
});

describe("the numbers", () => {
  it("are per kind and do not follow the filter for kinds", async () => {
    const exactly = (count: number) => ({ count, more: false });
    const expected = {
      task: exactly(3),
      comment: exactly(1),
      file: exactly(1),
      project: exactly(0),
      teamspace: exactly(0),
      base: exactly(0),
      personal: exactly(0),
      page: exactly(0),
      board: exactly(0),
      base_table: exactly(0),
      base_field: exactly(0),
      base_entry: exactly(0),
      base_app: exactly(0),
      message: exactly(0),
    };
    expect((await find("Sache")).counts).toEqual(expected);
    const files = await find("Sache", "editor", { kind: ["file"] });
    expect(files.counts).toEqual(expected);
    expect(files.items).toHaveLength(1);
    expect(
      (await find("Sache", "editor", { workspace: [ws.w2] })).counts,
    ).toMatchObject({
      task: exactly(1),
      file: exactly(0),
    });
  });

  it("end at a limit, and paging goes on behind it", async () => {
    sql(`BEGIN;
CREATE TEMP TABLE many ON COMMIT DROP AS SELECT gen_random_uuid() AS id, n FROM generate_series(1, ${SEARCH_MAX_COUNT + 1}) n;
INSERT INTO app.task_project (task_id, project_id, workspace_id) SELECT id, '${places.c}', '${ws.w2}' FROM many;
INSERT INTO app.task (id, workspace_id, title, status_id, updated_at)
  SELECT id, '${ws.w2}', 'Menge ' || n, (SELECT id FROM app.task_status WHERE workspace_id = '${ws.w2}' LIMIT 1),
         '2026-01-01'::timestamptz + n * interval '1 minute' FROM many;
COMMIT;`);
    const page = await find("Menge", "editor", {}, 3);
    expect(page.counts!.task).toEqual({ count: SEARCH_MAX_COUNT, more: true });
    const top = SEARCH_MAX_COUNT + 1;
    expect(page.items.map(({ title }) => title)).toEqual([
      `Menge ${top}`,
      `Menge ${top - 1}`,
      `Menge ${top - 2}`,
    ]);
    const next = await search(as("editor"), {
      text: "Menge",
      filter: {},
      limit: 2,
      after: page.next,
      counts: false,
    });
    expect(next.items.map(({ title }) => title)).toEqual([
      `Menge ${top - 3}`,
      `Menge ${top - 4}`,
    ]);
  });
});

describe("without a text", () => {
  it("lists what changed last, of every kind", async () => {
    const { items } = await find("", "editor", { place: [places.a, places.t] });
    const times = items.map(({ updatedAt }) => updatedAt!);
    expect(times).toEqual([...times].sort().reverse());
    expect(new Set(items.map(({ kind }) => kind))).toEqual(
      new Set(["task", "comment", "file", "project", "teamspace"]),
    );
    expect(items.every(({ titleMatches }) => titleMatches.length === 0)).toBe(
      true,
    );
    // A project that is renamed moves to the front.
    sql(
      `UPDATE app.project SET name = 'Projekt a' || ' neu' WHERE id = '${places.a}';`,
    );
    const [top] = (await find("", "editor", { place: [places.a] })).items;
    expect(top).toMatchObject({
      kind: "project",
      title: "Projekt a neu",
      person: null,
    });
  });
});
