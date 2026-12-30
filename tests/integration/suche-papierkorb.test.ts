import { randomBytes, randomUUID } from "node:crypto";
import Ajv2020 from "ajv/dist/2020";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import type { Actor } from "@/lib/auth/actor";
import { search, type SearchFilter } from "@/lib/search";
import { createApiTokenValue } from "@/lib/tokens/token";
import { baseUrl, psqlSession } from "./stack";
import {
  accounts,
  addComment,
  addLabel,
  addFile,
  addPage,
  addTask,
  as,
  find,
  literal,
  places,
  setUp,
  sql,
  tearDown,
  titles,
  tokens,
  ws,
  type Name,
  type Place,
} from "./suche-daten";

vi.mock("@/lib/db", async () => import("./psql-db"));

// What is in the trash: found over all places with project.edit and nowhere else, and tasks restored
// in another project. The restoration goes through the API.

const run = randomBytes(4).toString("hex");
const more = {
  owner: randomUUID(), // of w1, no member of a place
  commenter: randomUUID(), // comments in a, b and t
  partner: randomUUID(), // edits a and d
  reader: randomUUID(), // reads b only
};
type More = keyof typeof more;
/** A further project of w1 and an archived one. The editor edits both. */
const further = { d: randomUUID(), old: randomUUID() };
type Who = Name | keyof typeof tokens | More;
const actor = (who: Who): Actor =>
  who in more ? { accountId: more[who as More] } : as(who as Name);

const trash = (
  q: string,
  who: Who = "editor",
  filter: SearchFilter = {},
  limit = 100,
) =>
  search(actor(who), {
    text: q,
    filter: { ...filter, deleted: true },
    limit,
    after: null,
    counts: true,
  });
const inTrash = async (q: string, who?: Who, filter?: SearchFilter) =>
  (await trash(q, who, filter)).items.map(({ title }) => title).sort();
const only = async (q: string, who?: Who) => {
  const { items } = await trash(q, who);
  expect(items, q).toHaveLength(1);
  return items[0]!;
};

/** Moves the first one to the trash and the others along with it. */
const remove = (
  table: "task" | "page",
  ids: string[],
  { by = "editor", ago = "1 minute", token = "" } = {},
) =>
  sql(`BEGIN;
SELECT set_config('buketz.acting_account', '${accounts[by as Name]}', true), set_config('buketz.acting_token', '${token}', true);
UPDATE app.${table} SET deleted_at = now() - interval '${ago}', deleted_with = '${ids[0]}'
 WHERE id IN (${ids.map(literal).join(",")});
COMMIT;`);
const putBelow = (child: string, parent: string) =>
  sql(`INSERT INTO app.task_parent (task_id, parent_id, workspace_id)
  SELECT '${child}', id, workspace_id FROM app.task WHERE id = '${parent}';`);

beforeAll(() => {
  setUp();
  const role = (key: string) =>
    `(SELECT id FROM app.role WHERE workspace_id IS NULL AND key = '${key}')`;
  const member = (place: string, kind: string, account: string, key: string) =>
    `('${place}', '${ws.w1}', '${kind}', '${account}', ${role(key)})`;
  sql(`BEGIN;
INSERT INTO app.auth_user (id, name, email, email_verified) VALUES
  ${Object.entries(more)
    .map(
      ([n, id]) =>
        `('${id}', 'Konto ${n}', '${n}-geloescht-${run}@qatlas-one.test', true)`,
    )
    .join(",")};
INSERT INTO app.workspace_member (workspace_id, user_id, role_id) VALUES
  ${Object.entries(more)
    .map(
      ([n, id]) =>
        `('${ws.w1}', '${id}', ${role(n === "owner" ? "owner" : "member")})`,
    )
    .join(",")};
INSERT INTO app.project (id, workspace_id, name, archived_at) VALUES
  ('${further.d}', '${ws.w1}', 'Projekt d', NULL), ('${further.old}', '${ws.w1}', 'Projekt alt', now());
INSERT INTO app.place_member (place_id, workspace_id, kind, user_id, role_id) VALUES
  ${[
    member(places.a, "project", more.commenter, "project_commenter"),
    member(places.b, "project", more.commenter, "project_commenter"),
    member(places.t, "teamspace", more.commenter, "project_commenter"),
    member(places.a, "project", more.partner, "project_editor"),
    member(further.d, "project", more.partner, "project_editor"),
    member(places.b, "project", more.reader, "project_viewer"),
    member(further.d, "project", accounts.editor, "project_editor"),
    member(further.old, "project", accounts.editor, "project_editor"),
  ].join(",")};
COMMIT;`);
});
afterAll(() => {
  tearDown();
  sql(
    `DELETE FROM app.auth_user WHERE id IN (${Object.values(more).map(literal).join(",")});`,
  );
});

describe("the search in the trash", () => {
  const ids = {} as Record<
    "a" | "below" | "b" | "both" | "c" | "x" | "page" | "subpage" | "expired",
    string
  >;
  let note = "";
  const word = (value: string) => [
    {
      type: "paragraph",
      content: [{ type: "text", text: value }],
    },
  ];
  beforeAll(() => {
    ids.a = addTask({ title: "Fund a", description: "Der alte Vertragstext" });
    ids.below = addTask({ title: "Fund a unten" });
    putBelow(ids.below, ids.a);
    ids.b = addTask({ title: "Fund b", in: ["b"] });
    ids.both = addTask({ title: "Fund beide", in: ["b", "a"] });
    ids.c = addTask({ title: "Fund c", in: ["c"] });
    ids.x = addTask({ title: "Fund x geheim", in: ["x"], by: "outsider" });
    ids.expired = addTask({ title: "Fund abgelaufen" });
    note = addLabel("Notiz");
    ids.page = addPage({
      labels: [note],
      title: "Fund Wissen",
      in: "t",
      content: word("Seitentext"),
    });
    ids.subpage = addPage({
      title: "Fund Kapitel",
      in: "t",
      below: ids.page,
      content: word("Kapiteltext"),
    });
    addComment(ids.a, "Fund besprochen");
    remove("task", [ids.b], { ago: "5 days" });
    remove("task", [ids.both], { ago: "4 days", token: tokens.onlyA });
    remove("task", [ids.c], { ago: "2 days" });
    remove("page", [ids.page, ids.subpage], { ago: "1 day" });
    remove("task", [ids.x], { by: "outsider" });
    remove("task", [ids.a, ids.below]);
    remove("task", [ids.expired], { ago: "30 days 1 minute" });
    addTask({ title: "Fund lebt" });
  });
  const inA = ["Fund a", "Fund a unten", "Fund beide"];
  const wiki = ["Fund Kapitel", "Fund Wissen"];
  const inW1 = [...inA, "Fund b", ...wiki].sort();

  it.each<[Who, string[]]>([
    ["editor", [...inW1, "Fund c"].sort()], // both workspaces at once
    ["owner", inW1],
    ["partner", inA],
    ["onlyA", inA],
    ["onlyW2", ["Fund c"]],
    ["outsider", ["Fund x geheim"]],
    ["viewer", []],
    ["commenter", []],
    ["reader", []],
    ["admin", []], // reads one place and administers the workspace
    ["none", []],
    ["stranger", []],
  ])("%s finds what lay where the account edits", async (who, expected) => {
    // By a word, a part, a mistyped word, exclusion and without a text, which take other ways.
    for (const q of [
      "Fund",
      "contains:und",
      "Funt",
      '"fund"',
      "!Vorhanden",
      "",
    ]) {
      const { items, counts } = await trash(q, who);
      expect(items.map(({ title }) => title).sort(), q).toEqual(expected);
      expect(
        Object.values(counts!).reduce((sum, { count }) => sum + count, 0),
        q,
      ).toBe(expected.length);
    }
  });

  it("without the state nothing of it appears, not even in a count", async () => {
    for (const [who, expected] of [
      ["editor", ["Fund lebt"]],
      ["viewer", ["Fund lebt"]],
      ["onlyW2", []],
      ["outsider", []],
    ] as const) {
      for (const q of ["Fund", "contains:fund", "Funt", "=Fund"]) {
        const { items, counts } = await find(q, who);
        expect(
          items.map(({ title }) => title),
          `${who} ${q}`,
        ).toEqual(expected);
        expect(items.every(({ deletion }) => deletion === null)).toBe(true);
        expect(counts!.task.count).toBe(expected.length);
        expect(counts!.page.count + counts!.comment.count).toBe(0);
      }
    }
    const everything = await titles("");
    expect(everything.filter((title) => title.includes("Fund"))).toEqual([
      "Fund lebt",
    ]);
    const filters: SearchFilter[] = [
      { place: [places.b] },
      { page: [ids.page] },
      { kind: ["page"] },
    ];
    for (const filter of filters) {
      expect(await titles("Fund", "editor", filter)).toEqual([]);
    }
  });

  it("the words of the trash are known, but the search finds nothing by them", async () => {
    const id = addTask({ title: "Nurpapier" });
    remove("task", [id]);
    sql("BEGIN; SELECT app.rebuild_search_index(); COMMIT;");
    expect(
      sql(
        `SELECT count(*) FROM app.search_word WHERE word = 'nurpapier' AND workspace_id = '${ws.w1}';`,
      ),
    ).toBe("1");
    for (const q of ["Nurpapier", "Nurpapeir", "contains:urpapi"]) {
      expect(await inTrash(q), q).toEqual(["Nurpapier"]);
      expect(await titles(q), q).toEqual([]);
    }
    // Only what the account itself could find is taken for the word that was meant.
    expect(await inTrash("Nurpapeir", "viewer")).toEqual([]);
    expect(await inTrash("Nurpapeir", "onlyW2")).toEqual([]);
    sql(`DELETE FROM app.task WHERE id = '${id}';`);
    expect(await inTrash("Nurpapier")).toEqual([]);
  });

  it("another form of a hidden word does not tell that it exists", async () => {
    // Only the hidden one is close enough to what is typed, the other one has the same stem.
    const shown = addTask({ title: "Zettelkasten" });
    const hidden = addTask({ title: "Zettelkastens", in: ["b"] });
    remove("task", [shown]);
    remove("task", [hidden]);
    expect(await inTrash("Zettelkastensxx")).toEqual([
      "Zettelkasten",
      "Zettelkastens",
    ]);
    expect(await inTrash("Zettelkasten", "partner")).toEqual(["Zettelkasten"]);
    expect(await inTrash("Zettelkastensxx", "partner")).toEqual([]);
    sql(`DELETE FROM app.task WHERE id IN ('${shown}', '${hidden}');`);
  });

  it("a hit tells who deleted it and when, what comes along and how long it stays", async () => {
    const hit = await only("=Vertragstext");
    expect(hit).toMatchObject({
      kind: "task",
      id: ids.a,
      title: "Fund a",
      parent: null,
      path: null,
      section: null,
      contentState: null,
      workspace: { id: ws.w1 },
      place: { id: places.a, kind: "project", archived: false },
      person: { type: "account", account: { id: accounts.editor } },
      deletion: {
        deletedBy: {
          type: "account",
          tokenName: null,
          account: { id: accounts.editor, name: "Konto editor" },
        },
        daysLeft: 30,
        below: 1,
        deletedWith: null,
        places: [{ id: places.a, kind: "project", name: "Projekt a" }],
        hiddenPlaces: 0,
        version: 2,
      },
    });
    expect(hit.updatedAt).toBe(hit.deletion!.deletedAt);
    expect(
      Date.parse(hit.deletion!.restorableUntil!) -
        Date.parse(hit.deletion!.deletedAt!),
    ).toBe(30 * 24 * 3600 * 1000);
    const { text, matches } = hit.excerpt!;
    expect(text.slice(...matches[0]!)).toBe("Vertragstext");

    expect((await only('"a unten"')).deletion).toMatchObject({
      below: 0,
      deletedWith: ids.a,
    });
    const page = await only("Seitentext", "owner");
    expect(page).toMatchObject({
      kind: "page",
      id: ids.page,
      labels: [{ id: note, name: "Notiz" }],
      pageType: { id: note, name: "Notiz" },
      place: { id: places.t, kind: "teamspace", name: "Handbuch" },
      deletion: { below: 1, daysLeft: 29, version: 1 },
    });
  });

  it("names hidden projects by their number alone", async () => {
    const all = await only("beide");
    expect(all.deletion).toMatchObject({
      deletedBy: { type: "agent", tokenName: "nur a" },
      places: [
        { id: places.a, name: "Projekt a" },
        { id: places.b, name: "Projekt b" },
      ],
      hiddenPlaces: 0,
    });
    for (const who of ["partner", "onlyA"] as const) {
      const hit = await only("beide", who);
      expect(hit.place!.id).toBe(places.a);
      expect(hit.deletion!.places.map(({ id }) => id)).toEqual([places.a]);
      expect(hit.deletion!.hiddenPlaces).toBe(1);
      expect(JSON.stringify(hit)).not.toMatch(
        new RegExp(`${places.b}|Projekt b`),
      );
      expect(await inTrash("Fund", who, { place: [places.b] })).toEqual([]);
    }
  });

  it("filters, person and days being those of the deletion", async () => {
    const day = (interval: string) =>
      sql(
        `SELECT to_char((now() - interval '${interval}') AT TIME ZONE 'UTC', 'YYYY-MM-DD');`,
      );
    const filtered = (filter: SearchFilter, q = "Fund") =>
      inTrash(q, "editor", filter);
    expect(await filtered({ kind: ["page"] })).toEqual(wiki);
    expect(await filtered({ kind: ["comment", "file"] })).toEqual([]);
    expect(await filtered({ workspace: [ws.w2] })).toEqual(["Fund c"]);
    expect(await filtered({ place: [places.t] })).toEqual(wiki);
    expect(await filtered({ person: [accounts.editor] })).toHaveLength(7);
    expect(await filtered({ person: [accounts.viewer] })).toEqual([]);
    expect(
      await filtered({ from: day("5 days"), until: day("5 days") }),
    ).toEqual(["Fund b"]);
    expect(await filtered({ page: [ids.subpage] })).toEqual(["Fund Kapitel"]);
    expect(await filtered({ page: [ids.page] })).toEqual(wiki);
    expect(await filtered({ titleOnly: true }, "Vertragstext")).toEqual([]);
    expect(await filtered({ titleOnly: true }, "Wissen")).toEqual([
      "Fund Wissen",
    ]);
    expect(await filtered({ archived: true })).toEqual([]);
    expect(await filtered({ archived: false })).toHaveLength(7);
    for (const name of ["label", "pageType"]) {
      expect(await filtered({ [name]: [note] }), name).toEqual(["Fund Wissen"]);
    }
    for (const name of ["place", "page", "status", "label", "pageType"]) {
      expect(await filtered({ [name]: [randomUUID()] }), name).toEqual([]);
    }
    const [status, label] = sql(`
SELECT status_id FROM app.task WHERE id = '${ids.b}';
WITH l AS (INSERT INTO app.label (workspace_id, name, position, color) VALUES ('${ws.w1}', 'rot', 1, 'red') RETURNING id, workspace_id)
INSERT INTO app.task_label (task_id, label_id, workspace_id) SELECT '${ids.b}', id, workspace_id FROM l RETURNING label_id;`).split(
      "\n",
    ) as [string, string];
    expect(await filtered({ status: [status] })).toEqual(
      [...inA, "Fund b"].sort(),
    );
    expect(await filtered({ label: [label] })).toEqual(["Fund b"]);
  });

  it("knows the search language and the synonyms of the workspace", async () => {
    sql(
      `INSERT INTO app.search_synonym (workspace_id, terms, keys) VALUES ('${ws.w1}', ARRAY['Fundsache', 'alte Vertragstexte', 'Kapitel'], '{}');`,
    );
    for (const [q, expected] of [
      ['"Fund a"', ["Fund a", "Fund a unten"]],
      ['"alte Vertragstext"', ["Fund a"]],
      ["Fund !unten !Wissen !Kapitel !c", ["Fund a", "Fund b", "Fund beide"]],
      ["unten | Wissen", ["Fund Wissen", "Fund a unten"]],
      ["contains:ertragst", ["Fund a"]],
      ["Vertragstexte", ["Fund a"]],
      ["=Vertragstexte", []],
      ["Vertragstetx", ["Fund a"]],
      ["der Vertragstext", ["Fund a"]],
      ["Fundsache", ["Fund Kapitel", "Fund a"]],
      ["alte Vertragstexte", ["Fund Kapitel", "Fund a"]],
      ["=Fundsache", []],
      ["Fund !Fund", []],
      ["!", []],
    ] as [string, string[]][]) {
      expect(await inTrash(q), q).toEqual([...expected].sort());
    }
  });

  it("lists the last deleted first, in pages, with and without a text", async () => {
    for (const q of ["", "Fund"]) {
      const { items } = await trash(q);
      const times = items.map(({ deletion }) => deletion!.deletedAt);
      expect(times).toEqual([...times].sort().reverse());
      const seen: string[] = [];
      let after: Awaited<ReturnType<typeof search>>["next"] = null;
      do {
        const page: Awaited<ReturnType<typeof search>> = await search(
          as("editor"),
          {
            text: q,
            filter: { deleted: true },
            limit: 2,
            after,
            counts: false,
          },
        );
        seen.push(...page.items.map(({ id }) => id));
        after = page.next;
      } while (after && seen.length < 20);
      expect(seen).toEqual(items.map(({ id }) => id));
    }
  });

  it("takes what is over for gone, also after a change of the setting", async () => {
    expect(await inTrash("abgelaufen")).toEqual([]);
    const set = (days: number) =>
      sql(
        `UPDATE app.workspace_setting SET trash_days = ${days} WHERE workspace_id = '${ws.w2}';`,
      );
    set(60);
    expect((await only("=c")).deletion!.daysLeft).toBe(58);
    set(1);
    expect(await inTrash("Fund", "onlyW2")).toEqual([]);
    expect((await trash("Fund", "onlyW2")).counts!.task.count).toBe(0);
    set(30);
  });

  it("the database shows the entries only to those who may edit", () => {
    const count = (who: Who) =>
      psqlSession(
        "buketz_app",
        `BEGIN; SELECT set_config('buketz.acting_account', '${actor(who).accountId}', true) \\g /dev/null
SELECT count(*) FROM app.search_trash_entry
 WHERE object_id IN ('${ids.a}', '${ids.b}', '${ids.both}', '${ids.x}', '${ids.expired}');
COMMIT;`,
      );
    expect(count("editor")).toBe("3");
    expect(count("owner")).toBe("3");
    expect(count("partner")).toBe("2");
    expect(count("outsider")).toBe("1");
    for (const who of ["viewer", "commenter", "admin", "stranger"] as const) {
      expect(count(who), who).toBe("0");
    }
    for (const statement of [
      "DELETE FROM app.search_trash_entry;",
      "SELECT more_place_ids FROM app.search_trash_entry;",
      "SELECT app.search_trash_index('task', NULL);",
      `SELECT app.count_deleted_below('task', '${ids.a}');`,
    ]) {
      expect(psqlSession("buketz_app", statement), statement).toContain(
        "permission denied",
      );
    }
  });

  it("follows every change and is what a rebuild makes", async () => {
    const id = addTask({ title: "Wandelfund" });
    remove("task", [id]);
    expect(await inTrash("Wandelfund", "partner")).toEqual(["Wandelfund"]);
    sql(`BEGIN;
INSERT INTO app.task_project (task_id, project_id, workspace_id) VALUES ('${id}', '${places.b}', '${ws.w1}');
DELETE FROM app.task_project WHERE task_id = '${id}' AND project_id = '${places.a}';
COMMIT;`);
    expect(await inTrash("Wandelfund", "partner")).toEqual([]);
    expect(await inTrash("Wandelfund")).toEqual(["Wandelfund"]);

    const state = () =>
      sql(`SELECT md5(string_agg(e::text, ';' ORDER BY kind, object_id)), count(*) FROM app.search_trash_entry e
        WHERE workspace_id IN ('${ws.w1}', '${ws.w2}');`);
    const before = state();
    expect(before).not.toMatch(/\|0$/);
    sql("BEGIN; SELECT app.rebuild_search_index(); COMMIT;");
    expect(state()).toBe(before);

    sql(
      `UPDATE app.task SET deleted_at = NULL, deleted_with = NULL WHERE id = '${id}';`,
    );
    expect(await inTrash("Wandelfund")).toEqual([]);
    expect(await titles("Wandelfund")).toEqual(["Wandelfund"]);
    const page = addPage({ title: "Wandelseite" });
    remove("page", [page]);
    expect(await inTrash("Wandelseite")).toEqual(["Wandelseite"]);
    sql(`DELETE FROM app.page WHERE id = '${page}';`);
    expect(await inTrash("Wandelseite")).toEqual([]);
  });
});

describe("over the API", () => {
  const callers = [
    "editor",
    "partner",
    "reader",
    "viewer",
    "commenter",
    "none",
    "admin",
    "outsider",
    "onlyA",
  ] as const;
  type Caller = (typeof callers)[number];
  const tok = Object.fromEntries(
    callers.map((n) => [n, createApiTokenValue()]),
  ) as Record<Caller, ReturnType<typeof createApiTokenValue>>;
  const accountOf = (n: Caller) =>
    n === "onlyA"
      ? accounts.editor
      : n in more
        ? more[n as More]
        : accounts[n as Name];

  const forgetRequests = () =>
    sql(`DELETE FROM app.auth_rate_limit WHERE key LIKE '%|/api/v1' AND split_part(key, '|', 1) IN
  (SELECT id::text FROM app.api_token WHERE name LIKE 'api % ${run}');`);
  beforeAll(() => {
    sql(`INSERT INTO app.api_token (user_id, name, token_hash, prefix, workspace_ids, project_ids) VALUES
  ${callers.map((n) => `('${accountOf(n)}', 'api ${n} ${run}', '${tok[n].hash}', '${tok[n].displayPrefix}', ${n === "onlyA" ? `'{}', ARRAY['${places.a}'::uuid]` : "NULL, NULL"})`).join(",")};`);
  });
  beforeEach(() => {
    forgetRequests();
  });
  afterAll(() => {
    forgetRequests();
  });

  const request = (
    method: "GET" | "POST" | "DELETE",
    path: string,
    who: Caller = "editor",
    body?: object,
    headers: Record<string, string> = {},
  ) =>
    fetch(new URL(`/api/v1/${path}`, baseUrl), {
      method,
      headers: {
        Authorization: `Bearer ${tok[who].token}`,
        ...(body ? { "Content-Type": "application/json" } : {}),
        ...(method === "GET" ? {} : { "Idempotency-Key": randomUUID() }),
        ...headers,
      },
      body: body && JSON.stringify(body),
    });
  async function ok<T>(response: Response): Promise<T> {
    const body = await response.json();
    expect(response.status, JSON.stringify(body)).toBe(200);
    return body;
  }
  async function refusal(response: Response, status: number, code: string) {
    const body = await response.json();
    expect(response.status, JSON.stringify(body)).toBe(status);
    expect(body.error.code).toBe(code);
    return body.error as { message: string; field?: string };
  }

  type Trashed = { id: string; version: number };
  /** Tasks of these places, each below the first, deleted together. */
  async function deleted(title: string, ...at: Place[][]): Promise<Trashed> {
    const tasks = at.map((list, index) =>
      addTask({ title: index ? `${title} ${index}` : title, in: list }),
    );
    for (const id of tasks.slice(1)) putBelow(id, tasks[0]!);
    return ok(
      await request("DELETE", `tasks/${tasks[0]}`, "editor", undefined, {
        "If-Match": "1",
      }),
    );
  }
  type Task = {
    id: string;
    version: number;
    assignee: string | null;
    projects: { id: string }[];
    hiddenProjects: number;
    subtree: { affected: { id: string }[]; hidden: number };
  };
  const restore = (
    { id, version }: Trashed,
    projectId: string | undefined,
    who: Caller = "editor",
    headers = {},
  ) =>
    request(
      "POST",
      `tasks/${id}/restore`,
      who,
      { version, projectId },
      headers,
    );
  const preview = (
    { id }: { id: string },
    projectId: string,
    who: Caller = "editor",
  ) =>
    request("GET", `tasks/${id}/restore/preview?projectId=${projectId}`, who);
  /** The task and all below it: projects, sections, assignee and whether it is in the trash. */
  const stored = ({ id }: { id: string }) =>
    sql(`SELECT t.title, t.version, t.assignee_id, t.deleted_at IS NOT NULL,
       (SELECT string_agg(p.name || coalesce('/' || s.name, ''), ',' ORDER BY p.name) FROM app.task_project tp
          JOIN app.project p ON p.id = tp.project_id LEFT JOIN app.project_section s ON s.id = tp.section_id
         WHERE tp.task_id = t.id)
  FROM app.task t WHERE t.id = '${id}' OR t.id IN (SELECT task_id FROM app.task_parent WHERE parent_id = '${id}')
 ORDER BY t.title;`);
  const changes = `workspaces/${ws.w1}/changes`;
  const position = async () =>
    (await ok<{ nextCursor: string }>(await request("GET", changes)))
      .nextCursor;
  const since = async (cursor: string, id: string) =>
    (
      await ok<{ data: { id: string; projectId: string; kind: string }[] }>(
        await request("GET", `${changes}?limit=100&after=${cursor}`),
      )
    ).data
      .filter((entry) => entry.id === id)
      .map(({ kind, projectId }) => `${kind} ${projectId}`);

  it("the search answers as described, and only with the state from the trash", async () => {
    const task = await deleted("Schnittstelle", ["a", "b"], ["a"]);
    type Result = { data: (Trashed & Record<string, unknown>)[] };
    const get = async (query: string, who?: Caller) =>
      ok<Result>(await request("GET", `search?q=Schnittstelle&${query}`, who));
    const result = await get("state=deleted");
    expect(result.data).toHaveLength(2);
    expect(result.data.find(({ id }) => id === task.id)).toMatchObject({
      deletion: { below: 1, version: 2, hiddenPlaces: 0, daysLeft: 30 },
    });
    const document = await (await request("GET", "openapi.json")).json();
    const validate = new Ajv2020({
      strict: false,
      validateFormats: false,
    }).compile(
      document.paths["/api/v1/search"].get.responses[200].content[
        "application/json"
      ].schema,
    );
    expect(validate(result), JSON.stringify(validate.errors)).toBe(true);
    for (const query of ["", "state=active"]) {
      expect((await get(query)).data, query).toEqual([]);
    }
    for (const who of ["viewer", "commenter", "admin", "outsider"] as const) {
      expect((await get("state=deleted", who)).data, who).toEqual([]);
    }
    const token = await get("state=deleted", "onlyA");
    expect(token.data).toHaveLength(2);
    expect(JSON.stringify(token)).not.toContain(places.b);
    const error = await refusal(
      await request("GET", "search?state=gone"),
      400,
      "invalid_request",
    );
    expect(error.field).toBe("state");
  });

  it("restores a task with everything below it in another project alone", async () => {
    const task = await deleted("Umzug", ["a"], ["a", "b"], ["a"]);
    sql(`WITH s AS (INSERT INTO app.project_section (workspace_id, project_id, name, position)
  VALUES ('${ws.w1}', '${places.a}', 'Abschnitt', 1) RETURNING id)
UPDATE app.task_project SET section_id = s.id FROM s WHERE task_id = '${task.id}';
UPDATE app.task SET assignee_id = '${more.partner}' WHERE id = '${task.id}';`);
    const file = addFile("Anhang.pdf");
    sql(`INSERT INTO app.task_attachment (task_id, workspace_id, project_id, file_id)
  VALUES ('${task.id}', '${ws.w1}', '${places.a}', '${file}');`);
    task.version += 1; // the assignee

    const shown = await ok<{
      subtasks: number;
      releasesAssignee: boolean;
      newReaders: { id: string; name: string; role: string }[];
    }>(await preview(task, places.b));
    expect(shown).toEqual({
      subtasks: 2,
      releasesAssignee: true,
      newReaders: [
        {
          id: more.reader,
          name: "Konto reader",
          role: expect.any(String),
          external: false,
        },
      ],
    });
    expect(stored(task)).toContain("Umzug|3|" + more.partner + "|t|");

    const conflict = await request(
      "POST",
      `tasks/${task.id}/restore`,
      "editor",
      {
        version: 1,
        projectId: places.b,
      },
    );
    await refusal(conflict, 409, "version_conflict");

    const start = await position();
    const key = { "Idempotency-Key": randomUUID() };
    const restored = await ok<Task>(
      await restore(task, places.b, "editor", key),
    );
    expect(restored).toMatchObject({
      version: 4,
      assignee: null,
      projects: [{ id: places.b }],
      hiddenProjects: 0,
    });
    expect(restored.subtree.affected).toHaveLength(2);
    expect(await ok(await restore(task, places.b, "editor", key))).toEqual(
      restored,
    );
    expect(stored(task).split("\n")).toEqual([
      "Umzug|4||f|Projekt b",
      "Umzug 1|3||f|Projekt b",
      "Umzug 2|3||f|Projekt b",
    ]);
    // The other project was told of the deletion before and learns nothing of the new one.
    expect(await since(start, task.id)).toEqual([`upsert ${places.b}`]);
    expect(
      sql(`SELECT count(*) FROM app.task_attachment WHERE task_id = '${task.id}';
SELECT count(*) FROM app.file WHERE id = '${file}';`),
    ).toBe("0\n1");
    await refusal(
      await request("GET", `tasks/${task.id}`, "partner"),
      404,
      "not_found",
    );
    await ok(await request("GET", `tasks/${task.id}`, "reader"));
    expect(await titles("Umzug", "viewer")).toEqual([]);
    expect(await inTrash("Umzug")).toEqual([]);
    const history = await ok<{
      data: { field: string; oldValue: unknown; newValue: unknown }[];
    }>(await request("GET", `tasks/${task.id}/history`));
    expect(
      history.data.map(({ field, oldValue, newValue }) => [
        field,
        oldValue,
        newValue,
      ]),
    ).toEqual([
      ["deleted", null, null],
      ["restored", null, null],
      ["projects", null, places.b],
      ["projects", places.a, null],
      ["assignee", more.partner, null],
    ]);
  });

  it("keeps the place in the project when it leaves only the others", async () => {
    const task = await deleted("Behalten", ["a", "b"]);
    sql(`UPDATE app.task_project SET section_id = (SELECT id FROM app.project_section WHERE project_id = '${places.a}' LIMIT 1)
 WHERE task_id = '${task.id}' AND project_id = '${places.a}';`);
    expect(await ok(await preview(task, places.a))).toMatchObject({
      newReaders: [],
      releasesAssignee: false,
    });
    await ok(await restore(task, places.a));
    expect(stored(task)).toBe("Behalten|3||f|Projekt a/Abschnitt");
  });

  it("without a project all of them count, as before", async () => {
    const task = await deleted("Zurück", ["a", "b"]);
    const restored = await ok<Task>(await restore(task, undefined, "partner"));
    expect(restored).toMatchObject({
      projects: [{ id: places.a }],
      hiddenProjects: 1,
    });
    expect(stored(task)).toBe("Zurück|3||f|Projekt a,Projekt b");
  });

  it("changes nothing when a right is missing in one of the former projects", async () => {
    // The hidden project is the second one of the task, then of one below it.
    for (const at of [[["a", "b"]], [["a"], ["a", "b"]]] as Place[][][]) {
      const task = await deleted("Verwehrt", ...at);
      const before = stored(task);
      for (const response of [
        await preview(task, further.d, "partner"),
        await restore(task, further.d, "partner"),
      ]) {
        const error = await refusal(response, 403, "forbidden");
        expect(error.message).toContain("1 that the account does not see");
        expect(JSON.stringify(error)).not.toMatch(
          new RegExp(`${places.b}|Projekt b`),
        );
      }
      expect(stored(task)).toBe(before);
    }
    // One below that the account may not restore at all.
    const mixed = await deleted("Gemischt", ["a"], ["b"]);
    const before = stored(mixed);
    await refusal(await restore(mixed, further.d, "partner"), 403, "forbidden");
    expect(stored(mixed)).toBe(before);

    // A project that leaves sharing to its managers keeps its tasks from mere editors.
    const closed = await deleted("Geschlossen", ["b"]);
    const sharing = (to: string) =>
      sql(`UPDATE app.project SET sharing = '${to}' WHERE id = '${places.b}';`);
    sharing("managers");
    const error = await refusal(
      await restore(closed, further.d),
      403,
      "forbidden",
    );
    expect(error.message).toContain("Projekt b");
    const into = await deleted("Hinein", ["a"]);
    await refusal(await restore(into, places.b), 403, "forbidden");
    sharing("editors");
    expect(stored(closed)).toBe("Geschlossen|2||t|Projekt b");
    expect(stored(into)).toBe("Hinein|2||t|Projekt a");
  });

  it("refuses strangers, readers and projects that do not take it", async () => {
    const task = await deleted("Abgewiesen", ["a"]);
    const before = stored(task);
    for (const [who, target, status, code] of [
      ["viewer", places.a, 404, "not_found"],
      ["commenter", places.b, 404, "not_found"],
      ["admin", places.a, 404, "not_found"],
      ["none", places.b, 404, "not_found"],
      ["outsider", places.x, 404, "not_found"],
      ["onlyA", places.b, 404, "not_found"], // the token does not reach the target
      ["partner", places.b, 404, "not_found"], // does not see the target
      ["editor", randomUUID(), 404, "not_found"],
      ["editor", places.t, 404, "not_found"], // a teamspace holds no tasks
      ["editor", places.x, 404, "not_found"],
      ["editor", places.c, 400, "invalid_request"], // another workspace
      ["editor", further.old, 409, "conflict"],
    ] as const) {
      const name = `${who} ${target}`;
      for (const response of [
        await preview(task, target, who),
        await restore(task, target, who),
      ]) {
        const error = await refusal(response, status, code);
        expect(error.message, name).not.toContain("Abgewiesen");
      }
    }
    sql(
      `UPDATE app.place_member SET role_id = (SELECT id FROM app.role WHERE workspace_id IS NULL AND key = 'project_viewer')
 WHERE place_id = '${further.d}' AND user_id = '${more.partner}';`,
    );
    await refusal(await restore(task, further.d, "partner"), 403, "forbidden");
    expect(stored(task)).toBe(before);
  });

  it("only one of two restorations at the same time counts", async () => {
    const task = await deleted("Zugleich", ["a"]);
    const answers = await Promise.all([
      restore(task, places.b),
      restore(task, further.d),
    ]);
    expect(answers.map(({ status }) => status).sort()).toEqual([200, 404]);
    expect(stored(task)).toMatch(/\|f\|Projekt [bd]$/);
  });
});
