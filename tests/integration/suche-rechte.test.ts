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
  tokens,
  ws,
  type Name,
} from "./suche-daten";
import { search, type SearchFilter } from "@/lib/search";
import { psqlSession } from "./stack";

vi.mock("@/lib/db", async () => import("./psql-db"));

// Who finds what, and what an answer must not tell. Everything holds the word "Fund".
const noon = "2026-03-04T12:34:56.789Z";
const ids = {} as Record<
  "a" | "b" | "both" | "c" | "x" | "comment" | "deleted",
  string
>;

beforeAll(() => {
  setUp();
  ids.a = addTask({ title: "Fund a", in: ["a"], changedAt: noon });
  ids.b = addTask({ title: "Fund b", in: ["b"], changedAt: noon });
  ids.both = addTask({
    title: "Fund a und b",
    in: ["b", "a"],
    by: "viewer",
    changedAt: noon,
  });
  ids.c = addTask({ title: "Fund c", in: ["c"], byToken: "onlyW2" });
  ids.x = addTask({ title: "Fund x geheim", in: ["x"], by: "outsider" });
  ids.deleted = addTask({ title: "Fund weg", deleted: true });
  addComment(ids.b, "Fund verborgen");
  ids.comment = addComment(ids.a, "Fund besprochen", "viewer");
  addComment(ids.x, "Fund fremd", "outsider");
  addFile("Fund.pdf", "b");
  sql(
    `UPDATE app.teamspace SET description = 'Fund im Wissen' WHERE id = '${places.t}';`,
  );
});
afterAll(tearDown);

const everything = [
  "Fund a",
  "Fund a und b",
  "Fund a: Fund besprochen",
  "Fund b",
  "Fund b: Fund verborgen",
  "Fund c",
  "Fund.pdf",
  "Handbuch",
];
const inA = ["Fund a", "Fund a und b", "Fund a: Fund besprochen"];

describe("who finds what", () => {
  it.each<[Name | keyof typeof tokens, string[]]>([
    ["editor", everything], // both workspaces at once
    ["viewer", [...inA, "Handbuch"]],
    ["none", []],
    ["stranger", []],
    ["admin", inA],
    ["outsider", ["Fund x geheim", "Fund x geheim: Fund fremd"]],
    ["onlyA", inA],
    ["onlyW2", ["Fund c"]],
  ])("%s", async (who, expected) => {
    expect(await titles("Fund", who)).toEqual([...expected].sort());
    const { counts } = await find("Fund", who);
    expect(
      Object.values(counts!).reduce((sum, { count }) => sum + count, 0),
    ).toBe(expected.length);
    // The same by parts, similar words and exclusion, which take other ways.
    expect(await titles("contains:und !Projekt", who)).toEqual(
      [...expected].sort(),
    );
    expect(await titles("Funt", who)).toEqual([...expected].sort());
    const others = await titles("!Fund", who);
    expect(
      others.filter((title) => !/^(Projekt|Handbuch)/.test(title)),
    ).toEqual([]);
    expect((await titles("", who)).filter((t) => t.includes("Fund"))).toEqual(
      expected.filter((title) => title.includes("Fund")).sort(),
    );
  });

  it("ends with the right, the membership and the token", async () => {
    const without = async (change: string, who: Name | keyof typeof tokens) => {
      const back = await titles("Fund", who);
      expect(back.length).toBeGreaterThan(0);
      sql(change);
      return titles("Fund", who);
    };
    sql(
      `CREATE TABLE app.suche_saved AS SELECT * FROM app.place_member WHERE user_id = '${accounts.viewer}';`,
    );
    try {
      expect(
        await without(
          `DELETE FROM app.place_member WHERE user_id = '${accounts.viewer}' AND place_id = '${places.a}';`,
          "viewer",
        ),
      ).toEqual(["Handbuch"]);
    } finally {
      sql(`INSERT INTO app.place_member SELECT * FROM app.suche_saved s
             WHERE NOT EXISTS (SELECT 1 FROM app.place_member m WHERE m.place_id = s.place_id AND m.user_id = s.user_id);
           DROP TABLE app.suche_saved;`);
    }
    expect(
      await without(
        `UPDATE app.api_token SET revoked_at = now() WHERE id = '${tokens.onlyA}';`,
        "onlyA",
      ),
    ).toEqual([]);
    sql(
      `UPDATE app.api_token SET revoked_at = NULL WHERE id = '${tokens.onlyA}';`,
    );
  });

  it("finds nothing without an account or with the token of another", async () => {
    const mismatched = { accountId: accounts.outsider, tokenId: tokens.onlyA };
    const page = await search(mismatched, {
      text: "Fund",
      filter: {},
      limit: 10,
      after: null,
      counts: true,
    });
    expect(page.items).toEqual([]);
    expect(
      psqlSession(
        "buketz_app",
        `SELECT app.search('{"limit": 10, "counts": true, "groups": [[{"type": "word", "text": "Fund", "not": false}]]}') -> 'counts';`,
      ),
    ).toBe("{}");
  });
});

describe("a task in several projects", () => {
  it("appears once, at a project the actor sees", async () => {
    const of = async (who: Name, filter: SearchFilter = {}) =>
      (await find("=Fund =und", who, filter)).items.map(({ id, place }) => [
        id,
        place!.id,
      ]);
    expect(await of("viewer")).toEqual([[ids.both, places.a]]);
    expect(await of("editor")).toHaveLength(1);
    expect(await of("editor", { place: [places.b] })).toEqual([
      [ids.both, places.b],
    ]);
    // A hidden project is like none.
    expect(await of("viewer", { place: [places.b] })).toEqual([]);
    expect(JSON.stringify(await find("Fund", "viewer"))).not.toContain(
      places.b,
    );
  });

  it("is archived if every project the actor sees is", async () => {
    sql(`UPDATE app.project SET archived_at = now() WHERE id = '${places.a}';`);
    try {
      expect(await titles("=Fund =und", "viewer", { archived: true })).toEqual([
        "Fund a und b",
      ]);
      expect(await titles("=Fund =und", "viewer", { archived: false })).toEqual(
        [],
      );
      expect(await titles("=Fund =und", "editor", { archived: true })).toEqual(
        [],
      );
      expect(await titles("=Fund =und", "editor", { archived: false })).toEqual(
        ["Fund a und b"],
      );
      // Asked for at the archived project it is not archived either.
      expect(
        await titles("=Fund =und", "editor", {
          archived: true,
          place: [places.a],
        }),
      ).toEqual([]);
      const [hit] = (await find("=Fund =und", "editor")).items;
      expect(hit!.place).toMatchObject({ id: places.b, archived: false });
    } finally {
      sql(
        `UPDATE app.project SET archived_at = NULL WHERE id = '${places.a}';`,
      );
    }
  });
});

describe("values that the actor does not see", () => {
  it("filter like values that do not exist", async () => {
    const unknown = "00000000-0000-4000-8000-000000000000";
    const foreignStatus = sql(
      `SELECT id FROM app.task_status WHERE workspace_id = '${ws.other}' LIMIT 1;`,
    );
    const pairs: [SearchFilter, SearchFilter][] = [
      [{ place: [places.b] }, { place: [unknown] }],
      [{ workspace: [ws.other] }, { workspace: [unknown] }],
      [{ status: [foreignStatus] }, { status: [unknown] }],
      [{ person: [accounts.outsider] }, { person: [unknown] }],
      [{ place: ["nonsense"] }, { place: [] }],
    ];
    for (const [hidden, missing] of pairs) {
      const answer = await find("Fund", "viewer", hidden);
      expect(answer).toEqual(await find("Fund", "viewer", missing));
      expect(answer.items).toEqual([]);
    }
  });

  it("do not show in the relevance or the cursor", async () => {
    // The words of all places of the workspace serve to read parts of words.
    const answers = () =>
      Promise.all(
        ["Funt", "contains:unt | contains:und", "Fund"].map((text) =>
          search(as("viewer"), {
            text,
            filter: {},
            limit: 1,
            after: null,
            counts: true,
          }),
        ),
      );
    const before = await answers();
    expect(before.every(({ next }) => next !== null)).toBe(true);
    const words = Array.from({ length: 300 }, (_, n) => `untund${n}`);
    const id = addTask({
      title: "Fundt Funtt Fuunt Fund",
      description: words.join(" "),
      in: ["b"],
    });
    expect(await answers()).toEqual(before);
    sql(`DELETE FROM app.task WHERE id = '${id}';`);
  });

  it("do not show in how a mistyped word is read", async () => {
    // "geheim" exists only where the viewer sees nothing, so the similar word is not looked for less.
    const id = addTask({ title: "Gehein", in: ["a"] });
    expect(await titles("geheim", "viewer")).toEqual(["Gehein"]);
    sql(`DELETE FROM app.task WHERE id = '${id}';`);
  });

  // With more than 50 places the search asks for them in another way.
  it.each([0, 60])(
    "do not change what other forms of a word and mistyped ones find, with %i more places",
    async (more) => {
      sql(`INSERT INTO app.project (id, workspace_id, name)
  SELECT gen_random_uuid(), '${ws.w1}', 'Weiteres ' || n FROM generate_series(1, ${more}) n;
INSERT INTO app.place_member (place_id, workspace_id, kind, user_id, role_id)
  SELECT p.id, p.workspace_id, 'project', '${accounts.viewer}', r.id FROM app.project p, app.role r
   WHERE p.workspace_id = '${ws.w1}' AND p.name LIKE 'Weiteres %'
     AND r.workspace_id IS NULL AND r.key = 'project_viewer';`);
      const shown = addTask({ title: "Zettelkasten", in: ["a"] });
      const inText = addTask({
        title: "Notiz",
        description: "Alte Zettelkasten",
        in: ["a"],
      });
      const cases: [string, SearchFilter][] = [
        "Zettelkastens",
        "Zettelkastensxx",
        "Zettelkasten",
        "Zettelkastenn",
        "Zettelkastensxx | Vorhandenes",
        "contains:kastens",
      ].flatMap((q): [string, SearchFilter][] => [
        [q, {}],
        [q, { titleOnly: true }],
      ]);
      const answers = (who: Name | keyof typeof tokens) =>
        Promise.all(cases.map(([q, filter]) => find(q, who, filter)));
      const before = [await answers("viewer"), await answers("onlyA")];
      expect(before[0]![0]!.items).toHaveLength(2);
      expect(before[0]![2]!.items).toHaveLength(0);
      expect(before[0]![6]!.items).toHaveLength(2);

      const hidden = [
        addTask({ title: "Zettelkastens", in: ["b"] }),
        addTask({ title: "Notiz", description: "Zettelkastens", in: ["b"] }),
        addTask({ title: "Zettelkastens", deleted: true }),
      ];
      expect([await answers("viewer"), await answers("onlyA")]).toEqual(before);
      // Whoever sees the word finds it, and what has the same stem.
      expect(await titles("Zettelkastensxx")).toEqual([
        "Notiz",
        "Notiz",
        "Zettelkasten",
        "Zettelkastens",
      ]);
      sql(
        `DELETE FROM app.task WHERE id IN (${[shown, inText, ...hidden].map((id) => `'${id}'`).join(",")});
DELETE FROM app.project WHERE workspace_id = '${ws.w1}' AND name LIKE 'Weiteres %';`,
      );
    },
  );
});

describe("person and time", () => {
  const hitsOf = async (who: Name, text = "Fund") =>
    new Map((await find(text, who)).items.map((hit) => [hit.id, hit]));

  it("come with the right to the history, of a comment always", async () => {
    const editor = await hitsOf("editor");
    expect(editor.get(ids.a)).toMatchObject({
      updatedOn: "2026-03-04",
      updatedAt: noon,
      person: {
        type: "account",
        tokenName: null,
        account: { id: accounts.editor, name: "Konto editor" },
      },
    });
    // The work of an agent does not appear as that of the account.
    expect(editor.get(ids.c)!.person).toMatchObject({
      type: "agent",
      tokenName: "nur w2",
    });
    const viewer = await hitsOf("viewer");
    expect(viewer.get(ids.a)).toMatchObject({
      updatedOn: "2026-03-04",
      updatedAt: null,
      person: null,
    });
    expect(viewer.get(ids.comment)).toMatchObject({
      person: { account: { id: accounts.viewer } },
    });
    expect(viewer.get(ids.comment)!.updatedAt).toMatch(/T/);
  });

  it("do not take whoever imported a comment for its author", async () => {
    const task = addTask({ title: "Herkunft" });
    sql(`BEGIN;
SELECT set_config('buketz.acting_account', '${accounts.editor}', true);
INSERT INTO app.task_comment (task_id, workspace_id, body, imported_author)
  VALUES ('${task}', '${ws.w1}', 'Importnotiz', 'Erika aus der Quelle');
COMMIT;`);
    const [hit] = (await find("Importnotiz", "viewer")).items;
    expect(hit!.person).toMatchObject({
      type: "import",
      name: "Erika aus der Quelle",
      importedBy: { type: "account", account: { id: accounts.editor } },
    });
    expect(
      await titles("Importnotiz", "editor", { person: [accounts.editor] }),
    ).toEqual([]);
    sql(`DELETE FROM app.task WHERE id = '${task}';`);
  });

  it("do not show in the filter for persons, the order or the cursor", async () => {
    // Its own task too: who made it is only told with the right.
    expect(
      await titles("Fund", "viewer", { person: [accounts.viewer] }),
    ).toEqual(["Fund a: Fund besprochen"]);
    expect(
      await titles("Fund", "viewer", { person: [accounts.editor] }),
    ).toEqual([]);
    expect(
      await titles("Fund", "editor", { person: [accounts.viewer] }),
    ).toEqual(["Fund a und b", "Fund a: Fund besprochen"]);

    const early = addTask({
      title: "Zeit eins",
      changedAt: "2026-03-05T01:00:00Z",
    });
    const late = addTask({
      title: "Zeit zwei",
      changedAt: "2026-03-05T23:00:00Z",
    });
    const order = async (who: Name, text: string) =>
      (await find(text, who)).items
        .map(({ id }) => id)
        .filter((id) => [early, late].includes(id));
    for (const text of ["Zeit", ""]) {
      expect(await order("editor", text)).toEqual([late, early]);
      expect(await order("viewer", text)).toEqual(
        [early, late].sort().reverse(),
      );
    }
    for (const [who, at] of [
      ["viewer", "2026-03-05T00:00:00.000000Z"],
      ["editor", "2026-03-05T23:00:00.000000Z"],
    ] as const) {
      const page = await search(as(who), {
        text: "Zeit",
        filter: {},
        limit: 1,
        after: null,
        counts: false,
      });
      expect(page.next!.at).toBe(at);
    }
  });
});

describe("the database itself", () => {
  const acting = (who: Name, statement: string) =>
    psqlSession(
      "buketz_app",
      `BEGIN; SELECT set_config('buketz.acting_account', '${accounts[who]}', true) \\g /dev/null
${statement}
COMMIT;`,
    );

  it("shows entries only where the account sees a place, and never which others there are", () => {
    const count = `SELECT count(*) FROM app.search_entry WHERE title LIKE 'Fund%';`;
    expect(acting("viewer", count)).toBe("2");
    expect(acting("none", count)).toBe("0");
    expect(acting("outsider", count)).toBe("1");
    expect(
      acting("viewer", "SELECT more_place_ids FROM app.search_entry;"),
    ).toContain("permission denied");
  });

  it("lets nobody write the index or read the words", () => {
    for (const statement of [
      "UPDATE app.search_entry SET title = 'x';",
      "DELETE FROM app.search_entry;",
      "SELECT * FROM app.search_word;",
      "SELECT * FROM app.search_kind;",
      "SELECT app.search_index('task', NULL);",
      "SELECT app.search_entry_index('task', NULL, true);",
      "SELECT app.rebuild_search_index();",
      "SELECT app.request_search_rebuild('task');",
      "SELECT * FROM app.search_rebuild;",
      "SELECT * FROM app.search_waiting_entry;",
      "SELECT * FROM app.search_word_round;",
      "SELECT app.is_search_word_used(gen_random_uuid(), 'x');",
    ]) {
      expect(acting("editor", statement), statement).toContain(
        "permission denied",
      );
    }
    expect(acting("editor", "SELECT app.rebuild_search_step();")).toContain(
      "only the worker renews the index",
    );
    expect(acting("editor", "SELECT app.index_waiting_entries();")).toContain(
      "only the worker indexes many entries",
    );
    expect(acting("editor", "SELECT app.remove_unused_words();")).toContain(
      "only the worker removes words",
    );
  });
});
