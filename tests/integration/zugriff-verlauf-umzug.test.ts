import { randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApiTokenValue } from "@/lib/tokens/token";
import { baseUrl, psql, psqlSession } from "./stack";

// The history of a page stays with who may see it where the page was, whoever moves it and wherever it
// goes. Through the API with tokens and in the database.
const run = randomBytes(4).toString("hex");
const names = [
  "keeper", // manages the project, edits in the first teamspace
  "mover", // edits the project without its history, manages both teamspaces
  "reader", // edits in the first teamspace alone
  "member", // of the workspace, in no place
  "outsider", // manages a project of another workspace
  "stranger", // account without any workspace
] as const;
type Name = (typeof names)[number];
const byName = <T>(make: (n: Name) => T) =>
  Object.fromEntries(names.map((n) => [n, make(n)])) as Record<Name, T>;
const ids = byName(() => randomUUID());
const tokens = byName(() => createApiTokenValue());
const ws = { own: randomUUID(), other: randomUUID() };
const project = randomUUID();
const gone = randomUUID(); // a project like the first one, deleted for good in a test
const foreign = randomUUID();
const first = randomUUID();
const second = randomUUID();
const personal = randomUUID();
const type = randomUUID();
const userList = names.map((n) => `'${ids[n]}'`).join(",");
const admin = (text: string) => {
  const out = psqlSession("postgres", text);
  expect(out, text).not.toMatch(/ERROR|FATAL/);
  return out;
};

type Page = { id: string; version: number; [key: string]: unknown };
type Target = { [key in `${"project" | "teamspace" | "personal"}Id`]?: string };
const toFirst = { teamspaceId: first };
const toSecond = { teamspaceId: second };
const home = { projectId: project };
const pageUrl = (id: string) => `/api/v1/pages/${id}`;

const send = (
  method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE",
  url: string,
  who: Name,
  body?: object,
  headers: Record<string, string> = {},
) =>
  fetch(new URL(url, baseUrl), {
    method,
    headers: {
      Authorization: `Bearer ${tokens[who].token}`,
      ...(body ? { "Content-Type": "application/json" } : {}),
      ...(method === "GET" ? {} : { "Idempotency-Key": randomUUID() }),
      ...headers,
    },
    body: body && JSON.stringify(body),
  });
const get = (url: string, who: Name) => send("GET", url, who);
async function ok<T = Page>(response: Response, status = 200): Promise<T> {
  const body = await response.json();
  expect(response.status, JSON.stringify(body)).toBe(status);
  return body;
}
async function refusal(response: Response, status: number, code: string) {
  const body = await response.json();
  expect(response.status, JSON.stringify(body)).toBe(status);
  expect(body.error.code).toBe(code);
}

const saveVersion = async (page: Page, name: string, who: Name) =>
  ok<{ number: number }>(
    await send("POST", `${pageUrl(page.id)}/versions`, who, { name }),
    201,
  );
/** A page of the keeper with a named version. */
async function create(title: string, parentId?: string, place = project) {
  const page = await ok(
    await send("POST", `/api/v1/projects/${place}/pages`, "keeper", {
      ...{ title, type, parentId },
      content: "alt",
    }),
    201,
  );
  await saveVersion(page, "alte Fassung", "keeper");
  return page;
}
const now = async (page: Page, who: Name) =>
  ok(await get(pageUrl(page.id), who));
const move = async (page: Page, target: Target, who: Name = "mover") =>
  ok(
    await send("PUT", `${pageUrl(page.id)}/place`, who, {
      version: (await now(page, who)).version,
      ...target,
    }),
  );

type Versions = {
  data: { number: number; name: string | null; actors: unknown[] }[];
  hiddenVersions: boolean;
};
const versions = async (page: Page, who: Name) =>
  ok<Versions>(await get(`${pageUrl(page.id)}/versions`, who));
const NOTHING = { data: [], nextCursor: null, hiddenVersions: true };
const nobody = {
  createdBy: null,
  createdByToken: null,
  createdAt: null,
  updatedBy: null,
  updatedByToken: null,
  updatedAt: null,
};
/** The versions that are there: what the agent of the keeper wrote, and the named one. */
const numbersOf = ({ id }: Page) => {
  const numbers = psql(
    "postgres",
    `SELECT string_agg(number::text, ',' ORDER BY number) FROM app.page_version
      WHERE page_id = '${id}' AND blocks IS NOT NULL`,
  ).split(",");
  expect(numbers).toHaveLength(2);
  return numbers;
};
/** Nothing that was before the move shows, and only that it is hidden. */
async function expectHidden(page: Page, who: Name) {
  expect(await versions(page, who)).toEqual(NOTHING);
  expect(await now(page, who)).toMatchObject(nobody);
  const [from, to] = numbersOf(page);
  const url = `${pageUrl(page.id)}/versions`;
  for (const hidden of [
    `${url}/${to}/content`,
    `${url}/compare?from=${from}&to=${to}`,
  ]) {
    await refusal(await get(hidden, who), 404, "not_found");
  }
}
async function expectShown(page: Page, who: Name) {
  const { data, hiddenVersions } = await versions(page, who);
  expect(data.map(({ name }) => name)).toContain("alte Fassung");
  expect(hiddenVersions).toBe(false);
  expect(await now(page, who)).toMatchObject({ createdBy: ids.keeper });
}

beforeAll(() => {
  const role = (level: string, key: string) =>
    `(SELECT id FROM app.role WHERE workspace_id IS NULL AND level = '${level}' AND key = '${key}')`;
  const at = (
    place: string,
    kind: "project" | "teamspace",
    n: Name,
    key: "manager" | "editor",
    workspace = ws.own,
  ) =>
    `('${place}', '${workspace}', '${kind}', '${ids[n]}', ${role("project", `project_${key}`)})`;
  const inOwn = ["keeper", "mover", "reader", "member"] as const;
  admin(`INSERT INTO app.auth_user (id, name, email, email_verified) VALUES
  ${names.map((n) => `('${ids[n]}', 'Konto ${n}', '${n}-umzug-${run}@buketz.test', true)`).join(",")};
INSERT INTO app.api_token (user_id, name, token_hash, prefix) VALUES
  ${names.map((n) => `('${ids[n]}', 'Agent ${n}', '${tokens[n].hash}', '${tokens[n].displayPrefix}')`).join(",")};
INSERT INTO app.workspace (id, name) VALUES ('${ws.own}', 'Umzug 1 ${run}'), ('${ws.other}', 'Umzug 2 ${run}');
INSERT INTO app.workspace_member (workspace_id, user_id, role_id) VALUES
  ${inOwn.map((n) => `('${ws.own}', '${ids[n]}', ${role("workspace", "member")})`).join(",")},
  ('${ws.other}', '${ids.outsider}', ${role("workspace", "member")});
INSERT INTO app.project (id, workspace_id, name, history_access) VALUES
  ('${project}', '${ws.own}', 'Kunde', 'managers'), ('${gone}', '${ws.own}', 'Weg', 'managers'),
  ('${foreign}', '${ws.other}', 'Fremd', 'editors');
INSERT INTO app.teamspace (id, workspace_id, name) VALUES
  ('${first}', '${ws.own}', 'Eins'), ('${second}', '${ws.own}', 'Zwei');
INSERT INTO app.place_member (place_id, workspace_id, kind, user_id, role_id) VALUES
  ${[
    ...[project, gone].flatMap((id) => [
      at(id, "project", "keeper", "manager"),
      at(id, "project", "mover", "editor"),
    ]),
    at(first, "teamspace", "mover", "manager"),
    at(first, "teamspace", "keeper", "editor"),
    at(first, "teamspace", "reader", "editor"),
    at(second, "teamspace", "mover", "manager"),
    at(foreign, "project", "outsider", "manager", ws.other),
  ].join(",")};
INSERT INTO app.personal (id, workspace_id, owner_id) VALUES ('${personal}', '${ws.own}', '${ids.mover}');
INSERT INTO app.page_type (id, workspace_id, name, position) VALUES ('${type}', '${ws.own}', 'Plan', 2);`);
});

afterAll(() => {
  admin(`DELETE FROM app.auth_rate_limit WHERE split_part(key, '|', 1) IN
  (SELECT id::text FROM app.api_token WHERE user_id IN (${userList}));
DELETE FROM app.job WHERE key IN (SELECT id::text FROM app.page WHERE workspace_id = '${ws.own}');
DELETE FROM app.workspace WHERE id IN ('${ws.own}', '${ws.other}');
DELETE FROM app.auth_user WHERE id IN (${userList});`);
});

describe("a page moved without the right to its history", () => {
  it("keeps it from everybody who may not see it in the old place, subpages included", async () => {
    const root = await create("Oben");
    const child = await create("Unten", root.id);
    await refusal(
      await get(`${pageUrl(root.id)}/versions`, "mover"),
      403,
      "forbidden",
    );
    const preview = await ok<{ newHistoryReaders: unknown[] }>(
      await get(
        `${pageUrl(root.id)}/place/preview?teamspaceId=${first}`,
        "mover",
      ),
    );
    expect(preview.newHistoryReaders).toEqual([]);

    expect(await move(root, toFirst)).toMatchObject(nobody);
    for (const page of [root, child]) {
      await expectHidden(page, "mover");
      await expectHidden(page, "reader");
      await expectShown(page, "keeper");
      for (const who of ["member", "outsider", "stranger"] as const) {
        await refusal(
          await get(`${pageUrl(page.id)}/versions`, who),
          404,
          "not_found",
        );
      }
    }
    const version = `${pageUrl(root.id)}/versions/${numbersOf(root)[0]}`;
    await refusal(
      await send("POST", `${version}/restore`, "mover", { revision: 1 }),
      404,
      "not_found",
    );
  });

  it("hides it in a personal area, after further moves and after the way back", async () => {
    const page = await create("Wandert");
    // Out of the project only its manager takes it into an area.
    await move(page, toFirst);
    await move(page, { personalId: personal });
    await expectHidden(page, "mover");
    await move(page, toSecond);
    await expectHidden(page, "mover");
    await move(page, home);
    await refusal(
      await get(`${pageUrl(page.id)}/versions`, "mover"),
      403,
      "forbidden",
    );
    await expectShown(page, "keeper");
    await move(page, toFirst);
    await expectHidden(page, "mover");
    await expectHidden(page, "reader");
    await expectShown(page, "keeper");
  });

  it("hides it also when it leaves the trash for another place, or moves with others", async () => {
    const page = await create("Papierkorb");
    await ok(
      await send("DELETE", pageUrl(page.id), "mover", undefined, {
        "If-Match": `"${page.version}"`,
      }),
    );
    await ok(
      await send("POST", `${pageUrl(page.id)}/restore`, "mover", {
        version: page.version,
        ...toFirst,
      }),
    );
    const other = await create("Mit anderen");
    await ok(
      await send("POST", "/api/v1/pages/move", "mover", {
        pages: [{ id: other.id, version: other.version }],
        ...toFirst,
      }),
    );
    for (const moved of [page, other]) {
      await expectHidden(moved, "mover");
      await expectShown(moved, "keeper");
    }
  });

  it("shows what happens later to who may see the history in the new place", async () => {
    const page = await create("Neu");
    await move(page, toFirst);
    const { number } = await saveVersion(page, "neue Fassung", "mover");
    // It does not tell how many there were.
    expect(number).toBe(1001);
    await ok(
      await send("PATCH", pageUrl(page.id), "reader", {
        version: page.version,
        title: "Neuer Titel",
      }),
    );
    for (const who of ["mover", "reader"] as const) {
      const { data, hiddenVersions } = await versions(page, who);
      expect(data[0]).toMatchObject({ number, name: "neue Fassung" });
      expect(JSON.stringify(data)).not.toContain("Konto keeper");
      expect(hiddenVersions).toBe(true);
      expect(await now(page, who)).toMatchObject({
        createdBy: null,
        createdAt: null,
        updatedBy: ids.reader,
      });
    }
    await expectShown(page, "keeper");
  });

  it("tells nothing of it in the search, the lists and the export", async () => {
    const title = `Umzugsseite ${run}`;
    const page = await create(title);
    await move(page, toFirst);
    type Hit = { id: string; person: unknown; updatedAt: string | null };
    const find = async (who: Name, more = "") =>
      (
        await ok<{ data: Hit[] }>(
          await get(
            `/api/v1/search?q=${encodeURIComponent(title)}&fields=id,person,updatedAt${more}`,
            who,
          ),
        )
      ).data.filter(({ id }) => id === page.id);
    expect(await find("mover")).toEqual([
      { id: page.id, person: null, updatedAt: null },
    ]);
    expect(await find("mover", `&person=${ids.keeper}`)).toEqual([]);
    expect(await find("keeper", `&person=${ids.keeper}`)).toHaveLength(1);

    const listed = await ok<{ data: Page[] }>(
      await get(
        `/api/v1/teamspaces/${first}/pages?limit=100&fields=id,lastChange`,
        "mover",
      ),
    );
    expect(listed.data.find(({ id }) => id === page.id)).toMatchObject({
      lastChange: { at: null, by: null },
    });

    const exported = async (who: Name) => {
      const { pages } = await ok<{ pages: Page[] }>(
        await get(`/api/v1/workspaces/${ws.own}/export`, who),
      );
      return pages.find(({ id }) => id === page.id)!;
    };
    const mine = await exported("mover");
    expect(mine).toMatchObject({
      ...{ createdAt: null, createdBy: null, createdByAgent: null },
      ...{ updatedAt: null, updatedBy: null, updatedByAgent: null },
      ...{ versions: [], hiddenVersions: true },
    });
    expect(JSON.stringify(mine)).not.toContain(ids.keeper);
    expect(await exported("keeper")).toMatchObject({
      createdBy: { id: ids.keeper },
      hiddenVersions: false,
    });
  });

  it("does not tell afterwards who a notification from before is about", async () => {
    const page = await create("Hinweis");
    const id = psql(
      "postgres",
      `INSERT INTO app.notification (account_id, event, events, page_id, actor_id)
       VALUES ('${ids.mover}', 'page_change', ARRAY['page_change'], '${page.id}', '${ids.keeper}') RETURNING id`,
    ).split("\n")[0]!;
    const read = async () =>
      (
        await ok<{ data: { id: string }[] }>(
          await get("/api/v1/notifications?limit=100", "mover"),
        )
      ).data.find((it) => it.id === id);
    expect(await read()).toMatchObject({ actor: null, createdAt: null });
    await move(page, toFirst);
    expect(await read()).toMatchObject({ actor: null, createdAt: null });
  });

  it("keeps it hidden from everybody when the old place is gone for good", async () => {
    const page = await create("Bleibt", undefined, gone);
    await move(page, toFirst);
    await expectShown(page, "keeper");
    admin(`BEGIN; DELETE FROM app.page WHERE place_id = '${gone}';
DELETE FROM app.project WHERE id = '${gone}'; DELETE FROM app.place WHERE id = '${gone}'; COMMIT;`);
    for (const who of ["keeper", "mover", "reader"] as const) {
      await expectHidden(page, who);
    }
  });
});

describe("a page moved with the right to its history", () => {
  it("takes it along for who may see the history in the new place", async () => {
    const page = await create("Mit Recht");
    const preview = await ok<{ newHistoryReaders: { id: string }[] }>(
      await get(
        `${pageUrl(page.id)}/place/preview?teamspaceId=${first}`,
        "keeper",
      ),
    );
    expect(preview.newHistoryReaders.map(({ id }) => id).sort()).toEqual(
      [ids.mover, ids.reader].sort(),
    );
    await move(page, toFirst, "keeper");
    for (const who of ["keeper", "mover", "reader"] as const) {
      await expectShown(page, who);
    }
  });
});

describe("the database", () => {
  /** What the runtime role reads for an account that acts in person. */
  const as = (who: Name, query: string) =>
    psqlSession(
      "buketz_app",
      `BEGIN; SELECT set_config('buketz.acting_account', '${ids[who]}', true) \\g /dev/null
${query}
COMMIT;`,
    );

  it("shows the entries, their actors and that some are hidden by the same rule", async () => {
    const page = await create("Tabellen");
    await move(page, toFirst);
    const rows = (who: Name) =>
      as(
        who,
        `SELECT (SELECT count(*) > 0 FROM page_version WHERE page_id = '${page.id}')::int
  || ',' || (SELECT count(*) > 0 FROM page_version_actor WHERE page_id = '${page.id}')::int
  || ',' || app.sees_page_past('${page.id}', '-infinity')::int
  || ',' || app.sees_page_past('${page.id}', NULL)::int
  || ',' || app.sees_page_past('${page.id}', clock_timestamp())::int
  || ',' || app.hides_page_past('${page.id}')::int;`,
      );
    expect(rows("keeper")).toBe("1,1,1,1,1,0");
    for (const who of [
      "mover",
      "reader",
      "member",
      "outsider",
      "stranger",
    ] as const) {
      expect(rows(who), who).toBe("0,0,0,0,1,1");
    }
  });

  it("lets nobody read or change where a page was", async () => {
    const page = await create("Herkunft");
    await move(page, toFirst);
    const stored = () =>
      psql(
        "postgres",
        `SELECT string_agg(d::text, ';') FROM app.page_departure d WHERE page_id = '${page.id}'`,
      );
    const before = stored();
    expect(before).toContain(project);
    for (const who of ["keeper", "mover", "outsider", "stranger"] as const) {
      expect(as(who, "SELECT count(*) FROM page_departure;")).toBe("0");
      as(who, "UPDATE page_departure SET guarded = false;");
      as(who, "DELETE FROM page_departure;");
      expect(
        as(
          who,
          `INSERT INTO page_departure (page_id, workspace_id, left_at, place_id, guarded)
           VALUES ('${page.id}', '${ws.own}', now(), '${project}', false);`,
        ),
      ).toContain("row-level security");
    }
    expect(stored()).toBe(before);
  });

  it("counts what was done before the move apart from what came after it", async () => {
    const page = await create("Gemischt");
    const write = (who: Name) =>
      admin(`BEGIN;
UPDATE app.page_head SET revision = revision + 1 WHERE page_id = '${page.id}';
INSERT INTO app.page_change (page_id, workspace_id, revision, yjs_update, blocks, created_by)
  SELECT page_id, workspace_id, revision, '\\x0000', '{}', '${ids[who]}' FROM app.page_head WHERE page_id = '${page.id}';
COMMIT;`);
    const save = () =>
      Number(
        as(
          "mover",
          `SELECT app.save_page_version('${page.id}', NULL, '{"formatVersion": 1, "type": "doc"}', 'automatic', NULL);`,
        ),
      );
    const seen = async (who: Name) => {
      const { data } = await versions(page, who);
      return data.map(({ number, actors }) => [
        number,
        (actors as { account: { name: string } }[]).map(
          ({ account }) => account.name,
        ),
      ]);
    };
    write("keeper");
    await move(page, toFirst);
    // Saved only now, but it holds nothing newer than the move.
    const late = save();
    expect(await seen("mover")).toEqual([]);
    expect(await seen("keeper")).toContainEqual([late, ["Konto keeper"]]);

    await move(page, home);
    write("keeper");
    await move(page, toFirst);
    write("mover");
    const mixed = save();
    expect(await seen("mover")).toEqual([[mixed, ["Konto mover"]]]);
    expect(await seen("keeper")).toContainEqual([
      mixed,
      ["Konto keeper", "Konto mover"],
    ]);
  });
});
