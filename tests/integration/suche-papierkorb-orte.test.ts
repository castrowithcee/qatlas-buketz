import { randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { Actor } from "@/lib/auth/actor";
import { search, type SearchFilter } from "@/lib/search";
import {
  accounts,
  addComment,
  addFile,
  addPage,
  addTask,
  as,
  literal,
  places,
  setUp,
  sql,
  tearDown,
  tokens,
  ws,
  type Name,
} from "./suche-daten";

vi.mock("@/lib/db", async () => import("./psql-db"));

// Deleted places in the search: only in its trash and only for whoever may bring them back, and
// nothing of what is in them, for nobody.

const run = randomBytes(4).toString("hex");
const more = {
  manager: randomUUID(), // manages a, t and the base
  owner: randomUUID(), // of w1, no member of a place
};
const base = randomUUID();
const agent = randomUUID();
type Who = Name | keyof typeof tokens | keyof typeof more | "agent";
const actor = (who: Who): Actor =>
  who === "agent"
    ? { accountId: more.manager, tokenId: agent }
    : who in more
      ? { accountId: more[who as keyof typeof more] }
      : as(who as Name);

const look = async (
  deleted: boolean,
  text: string,
  who: Who,
  filter: SearchFilter = {},
) => {
  const { items, counts } = await search(actor(who), {
    text,
    filter: { ...filter, deleted },
    limit: 100,
    after: null,
    counts: true,
  });
  if (!filter.kind) {
    const all = Object.values(counts!).reduce((n, { count }) => n + count, 0);
    expect(all, `${who} ${text}`).toBe(items.length);
  }
  return items;
};
const inTrash = async (text: string, who: Who, filter?: SearchFilter) =>
  (await look(true, text, who, filter)).map(({ title }) => title).sort();
const alive = async (text: string, who: Who, filter?: SearchFilter) =>
  (await look(false, text, who, filter))
    .map(({ kind, title }) => `${kind} ${title}`)
    .sort();

const KIND = { [places.a]: "project", [places.t]: "teamspace", [base]: "base" };
const remove = (...ids: string[]) =>
  sql(
    `INSERT INTO app.trashed_place (place_id, workspace_id, kind, deleted_by)
  SELECT id, workspace_id, kind, '${more.manager}' FROM app.place WHERE id IN (${ids.map(literal).join(",")});`,
  );
const restore = (...ids: string[]) =>
  sql(
    `DELETE FROM app.trashed_place WHERE place_id IN (${ids.map(literal).join(",")});`,
  );
const index = () =>
  sql(`SELECT md5(string_agg(e::text, ';' ORDER BY e.kind, e.object_id)) FROM app.search_entry e WHERE e.workspace_id = '${ws.w1}';
SELECT md5(string_agg(e::text, ';' ORDER BY e.kind, e.object_id)) FROM app.search_trash_entry e WHERE e.workspace_id = '${ws.w1}';`);

const everybody: Who[] = [
  "manager",
  "owner",
  "editor",
  "viewer",
  "admin",
  "none",
  "agent",
  "onlyA",
  "outsider",
  "stranger",
];
const MAY: Who[] = ["manager", "owner"];
/** One title as a word, a part, exactly, mistyped and by a filter alone. */
const waysTo = (word: string) => [
  word,
  `contains:${word.slice(1, -1)}`,
  `=${word}`,
  word.slice(0, -2) + word.at(-1) + word.at(-2),
];

beforeAll(() => {
  setUp();
  const role = (key: string) =>
    `(SELECT id FROM app.role WHERE workspace_id IS NULL AND key = '${key}')`;
  sql(`BEGIN;
INSERT INTO app.auth_user (id, name, email, email_verified) VALUES
  ${Object.entries(more)
    .map(
      ([n, id]) =>
        `('${id}', 'Konto ${n}', '${n}-orte-suche-${run}@qatlas-one.test', true)`,
    )
    .join(",")};
INSERT INTO app.workspace_member (workspace_id, user_id, role_id) VALUES
  ('${ws.w1}', '${more.manager}', ${role("member")}), ('${ws.w1}', '${more.owner}', ${role("owner")});
INSERT INTO app.api_token (id, user_id, name, token_hash, prefix)
  VALUES ('${agent}', '${more.manager}', 'Agent', 'orte-${run}', 'x');
UPDATE app.project SET name = 'Projekt Wolkenbruch' WHERE id = '${places.a}';
UPDATE app.teamspace SET name = 'Nebelkammer', description = 'Sammelt Wolkenbilder' WHERE id = '${places.t}';
INSERT INTO app.base (id, workspace_id, name) VALUES ('${base}', '${ws.w1}', 'Gewitterliste');
INSERT INTO app.base_table (id, workspace_id, base_id, name, position)
  VALUES ('${randomUUID()}', '${ws.w1}', '${base}', 'Blitztabelle', 1);
INSERT INTO app.place_member (place_id, workspace_id, kind, user_id, role_id) VALUES
  ${Object.entries(KIND)
    .map(
      ([id, kind]) =>
        `('${id}', '${ws.w1}', '${kind}', '${more.manager}', ${role("project_manager")})`,
    )
    .join(",")};
COMMIT;`);
});
afterAll(() => {
  tearDown();
  sql(
    `DELETE FROM app.auth_user WHERE id IN (${Object.values(more).map(literal).join(",")});`,
  );
});

describe("a deleted place", () => {
  it("is found in the trash alone, and only by whoever may bring it back", async () => {
    const found: [word: string, title: string, id: string][] = [
      ["Wolkenbruch", "Projekt Wolkenbruch", places.a],
      ["Nebelkammer", "Nebelkammer", places.t],
      ["Gewitterliste", "Gewitterliste", base],
      ["Blitztabelle", "Gewitterliste", base],
    ];
    for (const [word, title, id] of found) {
      expect(await alive(word, "manager")).toEqual([`${KIND[id]} ${title}`]);
      expect(await inTrash(word, "manager")).toEqual([]);
    }
    remove(places.a, places.t, base);
    for (const [word, title] of found) {
      for (const text of waysTo(word)) {
        for (const who of everybody) {
          expect(await alive(text, who), `${who} ${text}`).toEqual([]);
          expect(await inTrash(text, who), `${who} ${text}`).toEqual(
            MAY.includes(who) ? [title] : [],
          );
        }
      }
    }
    const all = found.slice(0, 3).map(([, title]) => title);
    for (const who of everybody) {
      expect(await inTrash("", who), who).toEqual(
        MAY.includes(who) ? all.toSorted() : [],
      );
    }

    const [hit] = await look(true, "Wolkenbruch", "owner");
    expect(hit).toMatchObject({
      kind: "project",
      id: places.a,
      workspace: { id: ws.w1 },
      place: {
        id: places.a,
        kind: "project",
        name: "Projekt Wolkenbruch",
        archived: false,
      },
      person: { type: "account", account: { id: more.manager } },
      deletion: {
        deletedAt: expect.any(String),
        deletedBy: { type: "account", account: { id: more.manager } },
        daysLeft: 30,
        below: 0,
        deletedWith: null,
        places: [],
        hiddenPlaces: 0,
        version: Number(
          sql(`SELECT version FROM app.project WHERE id = '${places.a}';`),
        ),
      },
    });
  });

  it("follows the filters", async () => {
    sql(
      `UPDATE app.teamspace SET archived_at = now() WHERE id = '${places.t}';`,
    );
    const three = ["Gewitterliste", "Nebelkammer", "Projekt Wolkenbruch"];
    const cases: [SearchFilter, string[]][] = [
      [{ kind: ["project", "base"] }, ["Gewitterliste", three[2]!]],
      [{ kind: ["task"] }, []],
      [{ place: [places.t] }, ["Nebelkammer"]],
      [{ place: [places.b] }, []],
      [{ workspace: [ws.w1] }, three],
      [{ workspace: [ws.w2] }, []],
      [{ person: [more.manager] }, three],
      [{ person: [accounts.editor] }, []],
      [{ archived: true }, ["Nebelkammer"]],
      [{ archived: false }, ["Gewitterliste", three[2]!]],
      [{ until: "2020-01-01" }, []],
    ];
    for (const [filter, expected] of cases) {
      expect(await inTrash("", "manager", filter)).toEqual(expected);
    }
    // By its description, unless only the title counts.
    expect(await inTrash("Wolkenbilder", "owner")).toEqual(["Nebelkammer"]);
    expect(await inTrash("Wolkenbilder", "owner", { titleOnly: true })).toEqual(
      [],
    );
    const [archived] = await look(true, "Nebelkammer", "manager");
    expect(archived!.place!.archived).toBe(true);
    sql(
      `UPDATE app.teamspace SET archived_at = NULL WHERE id = '${places.t}';`,
    );
  });

  it("is where it belongs after every step, as after building all anew", async () => {
    const same = () => {
      const before = index();
      sql("BEGIN; SELECT app.rebuild_search_index(); COMMIT;");
      expect(index()).toBe(before);
    };
    same();
    restore(places.a, places.t, base);
    expect(await alive("Wolkenbruch", "manager")).toEqual([
      "project Projekt Wolkenbruch",
    ]);
    expect(await inTrash("", "manager")).toEqual([]);
    same();
    sql(
      `UPDATE app.project SET name = 'Projekt Sonnenschein' WHERE id = '${places.a}';`,
    );
    remove(places.a);
    expect(await inTrash("Sonnenschein", "manager")).toEqual([
      "Projekt Sonnenschein",
    ]);
    expect(await inTrash("Wolkenbruch", "manager")).toEqual([]);
    same();
    // Over, or on its way out: the worker comes later.
    sql(
      `UPDATE app.trashed_place SET deleted_at = now() - interval '30 days 1 minute' WHERE place_id = '${places.a}';`,
    );
    expect(await inTrash("", "manager")).toEqual([]);
    sql(
      `UPDATE app.trashed_place SET deleted_at = now(), purge_started_at = now() WHERE place_id = '${places.a}';`,
    );
    expect(await inTrash("", "manager")).toEqual([]);
    same();
    restore(places.a);
  });
});

describe("what is in a deleted place", () => {
  it("is found nowhere, not even what was deleted before", async () => {
    const gone = addTask({ title: "Zitronenfalter gelöscht" });
    const shared = addTask({ title: "Zitronenfalter beide", in: ["a", "b"] });
    const page = addPage({ title: "Zitronenfalter Seite" });
    const file = addFile("Zitronenfalter.pdf");
    const live = addTask({ title: "Zitronenfalter lebt" });
    addPage({ title: "Zitronenfalter Kapitel" });
    addComment(live, "Zitronenfalter gesehen");
    sql(`BEGIN;
SELECT set_config('buketz.acting_account', '${accounts.editor}', true);
UPDATE app.task SET deleted_at = now(), deleted_with = id WHERE id IN ('${gone}', '${shared}');
UPDATE app.page SET deleted_at = now(), deleted_with = id WHERE id = '${page}';
UPDATE app.file SET deleted_at = now() WHERE id = '${file}';
COMMIT;`);
    const before = {
      live: await alive("Zitronenfalter", "editor"),
      trash: await inTrash("Zitronenfalter", "editor"),
    };
    expect(before.live).toHaveLength(3);
    expect(before.trash).toHaveLength(4);

    remove(places.a);
    for (const who of everybody) {
      for (const text of waysTo("Zitronenfalter")) {
        expect(await alive(text, who), `${who} ${text}`).toEqual([]);
        // The one in the other project is found there by those who edit there.
        expect(await inTrash(text, who), `${who} ${text}`).toEqual(
          who === "editor" || who === "owner" ? ["Zitronenfalter beide"] : [],
        );
      }
      expect(await inTrash("", who, { page: [page] }), who).toEqual([]);
    }
    // And nothing tells of the deleted project.
    const [hit] = await look(true, "Zitronenfalter", "editor");
    expect(hit).toMatchObject({
      place: { id: places.b },
      deletion: {
        places: [{ id: places.b, kind: "project", name: "Projekt b" }],
        hiddenPlaces: 0,
      },
    });

    restore(places.a);
    expect(await alive("Zitronenfalter", "editor")).toEqual(before.live);
    expect(await inTrash("Zitronenfalter", "editor")).toEqual(before.trash);
  });

  it("is gone from the index with the place", () => {
    remove(places.a);
    sql(
      `UPDATE app.trashed_place SET deleted_at = now() - interval '31 days' WHERE place_id = '${places.a}';`,
    );
    const left = `SELECT count(*) FROM app.search_entry WHERE '${places.a}' IN (place_id::text, object_id::text);
SELECT count(*) FROM app.search_trash_entry WHERE '${places.a}' IN (place_id::text, object_id::text);`;
    expect(sql(left)).not.toBe("0\n0");
    sql(
      `DO $$ BEGIN WHILE app.purge_place('${places.a}', 2) LOOP NULL; END LOOP; END $$;`,
    );
    expect(sql(left)).toBe("0\n0");
    const before = index();
    sql("BEGIN; SELECT app.rebuild_search_index(); COMMIT;");
    expect(index()).toBe(before);
  });
});
