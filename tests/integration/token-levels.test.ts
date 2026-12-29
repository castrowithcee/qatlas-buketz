import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { endpoints } from "@/lib/api/endpoints";
import { changeApiToken, createApiToken } from "@/lib/tokens";
import { gainKey } from "@/lib/tokens/gains";
import {
  TOKEN_AREAS,
  TOKEN_LEVELS,
  type TokenArea,
  type TokenLevel,
  type TokenLevels,
} from "@/lib/tokens/levels";
import { createApiTokenValue } from "@/lib/tokens/token";
import {
  acting,
  admin,
  as,
  call,
  ids,
  newPage,
  ok,
  openSessions,
  pageRows,
  setRole,
  setUp,
  sql,
  status,
  team,
  tearDown,
  ws,
  type Name,
} from "./persoenlicher-bereich-daten";
import { waitFor } from "./stack";

// What a token may do in projects, knowledge and bases, each at its own level: every level where it
// stops, and that an area without access does not exist for it, whatever is asked. The member manages
// all places of the team, the admin of the workspace only reads them.
vi.mock("@/lib/db", async () => import("./psql-db"));
vi.mock("@/lib/auth/access", () => ({
  getSessionFor: (headers: Headers) => ({
    user: { id: headers.get("x-account") },
    session: { id: headers.get("x-account") },
  }),
}));

/** A word that names everything in the area and nothing else. */
const WORDS = {
  projects: "Oboe",
  knowledge: "Fagott",
  bases: "Klarinette",
} satisfies TokenLevelsOf<string>;
type TokenLevelsOf<T> = Record<TokenArea, T>;

const made = {
  task: randomUUID(),
  page: randomUUID(),
  table: randomUUID(),
  field: randomUUID(),
  links: { task: randomUUID(), project: randomUUID(), page: randomUUID() },
  fileField: randomUUID(),
  entry: randomUUID(),
  files: {
    projects: randomUUID(),
    knowledge: randomUUID(),
    bases: randomUUID(),
  },
};
/** The personal area of the member and the project in it. */
const personal = { area: "", project: "" };

/** Where the parameters of an address lead in the area. A page is read in the teamspace. */
const parameters = (): TokenLevelsOf<Record<string, string>> => ({
  projects: {
    projectId: team.project,
    taskId: made.task,
    fileId: made.files.projects,
  },
  knowledge: {
    teamspaceId: team.teamspace,
    pageId: made.page,
    fileId: made.files.knowledge,
  },
  bases: {
    baseId: team.base,
    tableId: made.table,
    entryId: made.entry,
    fileId: made.files.bases,
  },
});
const idsOf = (area: TokenArea) => [
  ...Object.values(parameters()[area]),
  ...(area === "projects" ? [personal.project] : []),
  ...(area === "knowledge" ? [personal.area] : []),
];

const levels = (
  projects: TokenLevel,
  knowledge = projects,
  bases = projects,
): TokenLevels => ({ projects, knowledge, bases });
const all = levels("manage");
const without = (area: TokenArea): TokenLevels => ({ ...all, [area]: "none" });

type Token = { id: string; token: string };
/** As the database keeps it, without a session. */
function tokenOf(who: Name, at: TokenLevels, readOnly?: boolean): Token {
  const value = createApiTokenValue();
  const id = randomUUID();
  readOnly ??= Object.values(at).every((l) => l === "none" || l === "read");
  admin(`INSERT INTO app.api_token (id, user_id, name, token_hash, prefix, read_only, projects_level, knowledge_level, bases_level)
  VALUES ('${id}', '${ids[who]}', 'Stufen', '${value.hash}', '${value.displayPrefix}', ${readOnly},
          '${at.projects}', '${at.knowledge}', '${at.bases}');`);
  return { id, token: value.token };
}
/** One statement of the runtime role for the token. */
const inDatabase = (token: Token, statement: string) =>
  acting(
    "member",
    `SELECT set_config('buketz.acting_token', '${token.id}', true) \\g /dev/null
${statement}`,
  );

const versionOf = (table: string, id: string) =>
  Number(sql(`SELECT version FROM app.${table} WHERE id = '${id}'`));
const PLACES = {
  projects: { path: `/projects/${team.project}`, table: "project" },
  knowledge: { path: `/teamspaces/${team.teamspace}`, table: "teamspace" },
  bases: { path: `/bases/${team.base}`, table: "base" },
} as const;
const idOf = {
  projects: team.project,
  knowledge: team.teamspace,
  bases: team.base,
};
const ENTRIES = `/bases/${team.base}/tables/${made.table}/entries`;
type Who = Name | Token;
/** Changes the place itself, which only its managers do. */
const manages = (who: Who, area: TokenArea) =>
  status(
    call(who, "PATCH", PLACES[area].path, {
      version: versionOf(PLACES[area].table, idOf[area]),
      description: randomUUID(),
    }),
  );
/** What needs the level there, and no lower one is enough. Nothing in a teamspace is only commented. */
const deeds: TokenLevelsOf<
  Partial<Record<Exclude<TokenLevel, "none">, (who: Who) => Promise<number>>>
> = {
  projects: {
    read: (who) => status(call(who, "GET", `/tasks/${made.task}`)),
    comment: (who) =>
      status(
        call(who, "POST", `/tasks/${made.task}/comments`, { body: "Gut" }),
      ),
    edit: (who) =>
      status(
        call(who, "POST", `/projects/${team.project}/tasks`, {
          title: "Oboe stimmen",
        }),
      ),
    manage: (who) => manages(who, "projects"),
  },
  knowledge: {
    read: (who) => status(call(who, "GET", `/pages/${made.page}`)),
    edit: (who) =>
      status(
        call(
          who,
          "POST",
          `/teamspaces/${team.teamspace}/pages`,
          newPage("Fagott lernen"),
        ),
      ),
    manage: (who) => manages(who, "knowledge"),
  },
  bases: {
    read: (who) => status(call(who, "GET", `${ENTRIES}/${made.entry}`)),
    comment: (who) =>
      status(
        call(who, "POST", `${ENTRIES}/${made.entry}/comments`, {
          body: "Gut",
        }),
      ),
    edit: (who) =>
      status(
        call(who, "POST", ENTRIES, {
          values: { [made.field]: "Klarinette leihen" },
        }),
      ),
    manage: (who) => manages(who, "bases"),
  },
};
const rank = (level: TokenLevel) => TOKEN_LEVELS.indexOf(level);

/** Every address that can be read with these ids, and only those that name one of them. */
const readable = (values: Record<string, string>, needs?: string[]) =>
  endpoints
    .filter(
      ({ method, responses }) =>
        method === "GET" && responses[200] !== "events",
    )
    .filter(({ path }) => !needs || needs.some((n) => path.includes(`{${n}}`)))
    .map(({ path }) =>
      path
        .replace(/^\/api\/v1/, "")
        .replace(/\{(\w+)\}/g, (whole, name: string) => values[name] ?? whole),
    )
    .filter((path) => !path.includes("{"));
const forgetRequests = () =>
  admin(`DELETE FROM app.auth_rate_limit WHERE split_part(key, '|', 1) IN
  (SELECT id::text FROM app.api_token WHERE user_id = '${ids.member}' UNION SELECT '${ids.member}');`);

beforeAll(async () => {
  setUp();
  // The audit log asks for a second factor.
  admin(`INSERT INTO app.auth_two_factor (secret, backup_codes, user_id, verified) VALUES ('s', 'b', '${ids.owner}', true);
UPDATE app.auth_user SET two_factor_enabled = true WHERE id = '${ids.owner}';`);
  openSessions();
  for (const place of Object.values(idOf)) {
    setRole("member", "project_manager", place);
  }
  const { task, page, table, field, links, fileField, entry, files } = made;
  const W = `'${ws.own}'`;
  const fileRows = TOKEN_AREAS.map((area) => {
    const { table: kind } = PLACES[area];
    return `BEGIN;
INSERT INTO app.file (id, workspace_id, ${kind}_id, name) VALUES ('${files[area]}', ${W}, '${idOf[area]}', '${WORDS[area]}.txt');
INSERT INTO app.file_version (file_id, workspace_id, number, name, content_type, size, sha256, storage_key)
  VALUES ('${files[area]}', ${W}, 1, '${WORDS[area]}.txt', 'application/octet-stream', 0, repeat('0', 64), gen_random_uuid());
UPDATE app.file_version SET scan_state = 'unscanned' WHERE file_id = '${files[area]}';
COMMIT;`;
  });
  admin(
    pageRows(ws.own, [
      { id: page, place: team.teamspace, title: "Fagott putzen" },
    ]),
  );
  // Everything is linked with everything, so that each area could tell of the others.
  admin(`UPDATE app.project SET name = 'Oboe' WHERE id = '${team.project}';
UPDATE app.teamspace SET name = 'Fagott' WHERE id = '${team.teamspace}';
UPDATE app.base SET name = 'Klarinette' WHERE id = '${team.base}';
WITH assigned AS (
  INSERT INTO app.task_project (task_id, project_id, workspace_id) VALUES ('${task}', '${team.project}', ${W}) RETURNING task_id)
INSERT INTO app.task (id, workspace_id, title, status_id)
  SELECT task_id, ${W}, 'Oboe putzen', (SELECT id FROM app.task_status WHERE workspace_id = ${W} LIMIT 1) FROM assigned;
${fileRows.join("\n")}
INSERT INTO app.base_table (id, workspace_id, base_id, name, position) VALUES ('${table}', ${W}, '${team.base}', 'Klarinettentabelle', 1);
INSERT INTO app.base_field (id, workspace_id, base_id, table_id, name, type, multiple, position) VALUES
  ('${field}', ${W}, '${team.base}', '${table}', 'Name', 'text', NULL, 1),
  ('${links.task}', ${W}, '${team.base}', '${table}', 'Aufgaben', 'link', true, 2),
  ('${links.project}', ${W}, '${team.base}', '${table}', 'Projekte', 'link', true, 3),
  ('${links.page}', ${W}, '${team.base}', '${table}', 'Seiten', 'link', true, 4),
  ('${fileField}', ${W}, '${team.base}', '${table}', 'Dateien', 'file', NULL, 5);
INSERT INTO app.base_link (field_id, workspace_id, base_id, table_id, target_kind) VALUES
  ${Object.entries(links)
    .map(
      ([kind, id]) => `('${id}', ${W}, '${team.base}', '${table}', '${kind}')`,
    )
    .join(",")};
INSERT INTO app.base_entry (id, workspace_id, base_id, table_id, doc, position)
  VALUES ('${entry}', ${W}, '${team.base}', '${table}', jsonb_build_object('${field}', 'Klarinette putzen'), 1);
INSERT INTO app.base_entry_link (field_id, base_id, entry_id, target_task_id, target_project_id, target_page_id, position, target_position) VALUES
  ('${links.task}', '${team.base}', '${entry}', '${task}', NULL, NULL, 1, 1),
  ('${links.project}', '${team.base}', '${entry}', NULL, '${team.project}', NULL, 1, 1),
  ('${links.page}', '${team.base}', '${entry}', NULL, NULL, '${page}', 1, 1);
INSERT INTO app.base_entry_file (workspace_id, base_id, entry_id, field_id, file_id, position) VALUES
  ${TOKEN_AREAS.map((area, i) => `(${W}, '${team.base}', '${entry}', '${fileField}', '${files[area]}', ${i + 1})`).join(",")};
INSERT INTO app.task_attachment (task_id, workspace_id, project_id, file_id)
  VALUES ('${task}', ${W}, '${team.project}', '${files.projects}');
INSERT INTO app.object_link (workspace_id, source_page_id, target_task_id) VALUES (${W}, '${page}', '${task}');
INSERT INTO app.page_reference (page_id, workspace_id, block_id, target_project_id) VALUES ('${page}', ${W}, 'b', '${team.project}');
INSERT INTO app.page_base_usage (page_id, workspace_id, base_id) VALUES ('${page}', ${W}, '${team.base}');
INSERT INTO app.page_file_usage (page_id, workspace_id, block_id, file_id) VALUES
  ${TOKEN_AREAS.map((area) => `('${page}', ${W}, '${area}', '${files[area]}')`).join(",")};
INSERT INTO app.notification (account_id, event, events, task_id) VALUES ('${ids.member}', 'comment', '{comment}', '${task}');
INSERT INTO app.notification (account_id, event, events, page_id) VALUES ('${ids.member}', 'page_change', '{page_change}', '${page}');
INSERT INTO app.notification (account_id, event, events, base_entry_id) VALUES ('${ids.member}', 'comment', '{comment}', '${entry}');`);
  personal.area = (
    await ok(call("member", "PUT", `/workspaces/${ws.own}/personal-area`))
  ).id;
  personal.project = (
    await ok(
      call("member", "POST", `/workspaces/${ws.own}/projects`, {
        name: "Oboe daheim",
        personal: true,
      }),
      201,
    )
  ).id;
});
afterAll(tearDown);

describe("a level", () => {
  for (const area of TOKEN_AREAS) {
    it(`allows in ${area} what it names and nothing above it`, async () => {
      const elsewhere = TOKEN_AREAS.find((other) => other !== area)!;
      for (const level of TOKEN_LEVELS) {
        // Edit in another area, so that it is this one that refuses and not that the token only reads.
        const token = tokenOf("member", {
          ...levels("none"),
          [elsewhere]: "edit",
          [area]: level,
        });
        for (const [needed, deed] of Object.entries(deeds[area])) {
          const answer = await deed(token);
          const what = `${needed} at ${level}`;
          if (level === "none") expect(answer, what).toBe(404);
          else if (rank(needed as TokenLevel) > rank(level)) {
            expect(answer, what).toBe(403);
          } else expect([200, 201], what).toContain(answer);
        }
      }
    });
  }

  it("adds nothing to what the account may do", async () => {
    const token = tokenOf("admin", all);
    for (const area of TOKEN_AREAS) {
      const { read, comment, edit, manage } = deeds[area];
      expect(await read!(token), area).toBe(200);
      for (const deed of [comment, edit, manage]) {
        if (deed) expect(await deed(token), area).toBe(403);
      }
    }
  });

  it("counts what is in a personal area by its kind, not by the area", async () => {
    const reads = (token: Token) =>
      Promise.all(
        [
          `/projects/${personal.project}`,
          `/teamspaces/${team.teamspace}`,
          `/workspaces/${ws.own}/personal-areas`,
        ].map(async (path) => {
          const response = await call(token, "GET", path);
          return (await response.text()).includes(personal.area)
            ? "with area"
            : response.status;
        }),
      );
    const own = (token: Token) =>
      status(call(token, "GET", `/projects/${personal.project}`));
    expect(await own(tokenOf("member", without("projects")))).toBe(404);
    expect(await own(tokenOf("member", without("knowledge")))).toBe(200);
    const [, teamspace, areas] = await reads(
      tokenOf("member", without("knowledge")),
    );
    expect([teamspace, areas]).toEqual([404, 200]);
    expect((await reads(tokenOf("member", without("projects"))))[2]).toBe(
      "with area",
    );
  });

  it("creates a place only where it manages, and governs the workspace only with all three", async () => {
    const makes = (token: Token, kind: string) =>
      status(
        call(token, "POST", `/workspaces/${ws.own}/${kind}`, { name: "Neu" }),
      );
    const kinds = {
      projects: "projects",
      knowledge: "teamspaces",
      bases: "bases",
    };
    for (const area of TOKEN_AREAS) {
      const one = tokenOf("member", { ...levels("edit"), [area]: "manage" });
      for (const other of TOKEN_AREAS) {
        expect(await makes(one, kinds[other]), `${other} with ${area}`).toBe(
          other === area ? 201 : 403,
        );
      }
      const almost = tokenOf("owner", { ...all, [area]: "edit" });
      expect(
        await status(call(almost, "GET", `/workspaces/${ws.own}/audit-log`)),
        area,
      ).toBe(403);
    }
    const whole = tokenOf("owner", all);
    expect(
      await status(call(whole, "GET", `/workspaces/${ws.own}/audit-log`)),
    ).toBe(200);
  });

  it("needs access to one area at least, and agrees with reading only", () => {
    expect(() => tokenOf("member", levels("none"))).toThrow();
    expect(() => tokenOf("member", levels("read"), false)).toThrow();
    expect(() => tokenOf("member", levels("edit"), true)).toThrow();
  });

  it("keeps a kind of place from every token that no area knows yet", () => {
    const token = tokenOf("member", all);
    const level = (kind: string) =>
      sql(
        `SELECT app.token_level(t, '${kind}') FROM app.api_token t WHERE id = '${token.id}'`,
      );
    const kinds = sql("SELECT DISTINCT kind FROM app.place").split("\n");
    expect(kinds.map(level)).toEqual(kinds.map(() => "manage"));
    expect(level("calendar")).toBe("none");
  });
});

describe("an area without access", () => {
  for (const hidden of TOKEN_AREAS) {
    it(`does not exist: ${hidden}`, async () => {
      const token = tokenOf("member", without(hidden));
      const whole = tokenOf("member", all);
      const told = (text: string) =>
        [WORDS[hidden], ...idsOf(hidden)].filter((mark) => text.includes(mark));

      // What it may read tells nothing of it, unlike for a token that has the area.
      let marks = 0;
      let read = 0;
      const searches = [
        ...TOKEN_AREAS.map((area) => `/search?q=${WORDS[area]}`),
        "/search?q=putzen",
      ];
      const seen = TOKEN_AREAS.filter((area) => area !== hidden).flatMap(
        (area) => readable(parameters()[area], Object.keys(parameters()[area])),
      );
      const paths = new Set([
        ...readable({ workspaceId: ws.own }),
        ...seen,
        ...searches,
        // Each file is somewhere else.
        ...TOKEN_AREAS.map((area) => `/files/${made.files[area]}/usages`),
      ]);
      for (const path of paths) {
        if (path.includes(made.files[hidden])) continue;
        // The files have no content here. What an archive holds is what the export without files tells.
        if (/\/archive$|\/files\/[^/]+\/content$/.test(path)) continue;
        if (read++ % 20 === 0) forgetRequests();
        const answer = await (await call(token, "GET", path)).text();
        // The address of the search holds the word, and so may its answer.
        if (!path.endsWith(WORDS[hidden])) {
          expect(told(answer), path).toEqual(
            // Whoever sees a private project learns the id of its area, whether or not they see the area.
            hidden === "knowledge" && answer.includes(personal.project)
              ? [personal.area].filter((id) => answer.includes(id))
              : [],
          );
        }
        const more = told(await (await call(whole, "GET", path)).text());
        marks += more.length;
      }
      expect(marks).toBeGreaterThan(10);

      // Each address of it answers as for something that is not there.
      const real = parameters()[hidden];
      const none = Object.fromEntries(
        Object.keys(real).map((name) => [name, randomUUID()]),
      );
      const there = readable(
        { workspaceId: ws.own, ...real },
        Object.keys(real),
      );
      const gone = readable(
        { workspaceId: ws.own, ...none },
        Object.keys(real),
      );
      expect(there.length).toBeGreaterThan(5);
      for (const [i, path] of there.entries()) {
        if (i % 20 === 0) forgetRequests();
        const [is, isNot] = await Promise.all(
          [path, gone[i]!].map(async (address) => {
            const response = await call(token, "GET", address);
            return `${response.status} ${await response.text()}`;
          }),
        );
        expect(is, path).toBe(isNot);
      }
    }, 240_000);
  }

  type Links = { data: unknown[]; hidden: number };
  const linked = (token: Token, path: string) =>
    ok<Links>(call(token, "GET", path));

  it("is not even a number", async () => {
    const task = `/tasks/${made.task}`;
    const page = `/pages/${made.page}`;
    const noKnowledge = tokenOf("member", without("knowledge"));
    const noProjects = tokenOf("member", without("projects"));
    const noBases = tokenOf("member", without("bases"));
    const nothing = { data: [], hidden: 0 };
    expect(await linked(noKnowledge, `${task}/links`)).toMatchObject(nothing);
    expect(await linked(noProjects, `${page}/links`)).toMatchObject(nothing);
    for (const path of [task, page]) {
      expect(await linked(noBases, `${path}/base-entries`)).toMatchObject(
        nothing,
      );
    }
    // Somebody who has no role there is told how many there are.
    admin(
      `DELETE FROM app.place_member WHERE place_id = '${team.teamspace}' AND user_id = '${ids.colleague}';`,
    );
    expect(
      await linked(tokenOf("colleague", all), `${task}/links`),
    ).toMatchObject({ data: [], hidden: 1 });
  });

  it("does not come with what changes", async () => {
    const changes = `/workspaces/${ws.own}/changes`;
    type Changes = { data: { id: string }[]; nextCursor: string };
    const readers = TOKEN_AREAS.map((area) => ({
      area,
      token: tokenOf("member", without(area)),
      start: "",
    }));
    for (const reader of readers) {
      reader.start = (
        await ok<Changes>(call(reader.token, "GET", `${changes}?limit=100`))
      ).nextCursor;
    }
    for (const area of TOKEN_AREAS) {
      expect(await manages("member", area)).toBe(200);
    }
    for (const { area, token, start } of readers) {
      const { data } = await ok<Changes>(
        call(token, "GET", `${changes}?limit=100&after=${start}`),
      );
      const changed = Object.values(idOf).filter((id) =>
        data.some((change) => change.id === id),
      );
      expect(changed.sort(), area).toEqual(
        Object.values(idOf)
          .filter((id) => id !== idOf[area])
          .sort(),
      );
    }
  });

  it("stays in what the token writes without seeing it", async () => {
    const token = tokenOf("member", without("knowledge"));
    const path = `${ENTRIES}/${made.entry}`;
    const files = () =>
      sql(
        `SELECT count(*) FROM app.base_entry_file WHERE entry_id = '${made.entry}' AND field_id = '${made.fileField}'`,
      );
    const before = files();
    await ok(
      call(token, "PATCH", path, {
        version: versionOf("base_entry", made.entry),
        values: { [made.field]: "Klarinette polieren" },
      }),
    );
    expect(files()).toBe(before);
    expect(
      sql(
        `SELECT count(*) FROM app.base_entry_link WHERE entry_id = '${made.entry}' AND target_page_id = '${made.page}'`,
      ),
    ).toBe("1");
  });
});

describe("a token from before the levels", () => {
  it("may do in the database what its account may, one that only reads all of the reading", () => {
    const rights = (token: Token | null) => {
      const statement = `SELECT string_agg(format('%s %s %s', p.id, r.permission, app.has_place_permission(p.id, r.permission)), ',' ORDER BY p.id, r.permission)
  FROM app.place p CROSS JOIN (SELECT DISTINCT permission FROM app.role_permission WHERE permission LIKE 'project.%') r;
SELECT string_agg(format('%s %s', r.permission, app.has_workspace_permission('${ws.own}', r.permission)), ',' ORDER BY r.permission)
  FROM (SELECT DISTINCT permission FROM app.role_permission WHERE permission NOT LIKE 'project.%') r;`;
      return token ? inDatabase(token, statement) : acting("member", statement);
    };
    // Exactly as such rows were written: without a word on levels.
    const old = (readOnly: boolean): Token => {
      const id = randomUUID();
      const { hash, displayPrefix, token } = createApiTokenValue();
      admin(
        `INSERT INTO app.api_token (id, user_id, name, token_hash, prefix, read_only) VALUES ('${id}', '${ids.member}', 'Alt', '${hash}', '${displayPrefix}', ${readOnly});`,
      );
      return { id, token };
    };
    const account = rights(null);
    expect(account).toContain("project.manage t");
    expect(rights(old(false))).toBe(account);
    expect(rights(old(true))).toBe(account);
  });

  it("only reads, and reads everything, if that is what it did", async () => {
    const token = tokenOf("owner", all, true);
    expect(
      await status(call(token, "GET", `/workspaces/${ws.own}/audit-log`)),
    ).toBe(200);
    for (const area of TOKEN_AREAS) {
      expect(await deeds[area].read!(token)).toBe(200);
      expect(await deeds[area].edit!(token)).toBe(403);
    }
  });
});

describe("a changed level", () => {
  const input = {
    name: "Laptop",
    allWorkspaces: true,
    ...{ workspaceIds: [], projectIds: [], teamspaceIds: [], baseIds: [] },
  };

  it("asks for more, takes less at once and ends what the token held", async () => {
    const created = await createApiToken(as("member"), {
      ...input,
      levels: levels("edit", "read", "none"),
    });
    if (created.status !== "created") throw new Error(created.status);
    const token = { id: created.summary.id, token: created.token };
    expect(created.summary).toMatchObject({
      readOnly: false,
      levels: levels("edit", "read", "none"),
      rights: { delete: true, export: false, import: false },
    });
    const change = (to: TokenLevels, confirmed: string[] = []) =>
      changeApiToken(as("member"), token.id, {
        ...input,
        ...{ levels: to, confirmed },
        version: versionOf("api_token", token.id),
      });
    type Changes = {
      data: { type: string; id: string; kind: string }[];
      nextCursor: string;
    };
    const read = (after: string) =>
      ok<Changes>(
        call(token, "GET", `/workspaces/${ws.own}/changes?limit=100${after}`),
      );
    const told = ({ data }: Changes) =>
      data.map(({ kind, id }) => `${kind} ${id}`);
    const start = (await read("")).nextCursor;

    // More of one area and of another: each of it is asked for.
    const more = levels("edit", "edit", "read");
    const asked = await change(more);
    expect(asked).toMatchObject({
      status: "needs_confirmation",
      gains: [
        { kind: "level", area: "knowledge", from: "read", to: "edit" },
        { kind: "level", area: "bases", from: "none", to: "read" },
      ],
    });
    if (asked.status !== "needs_confirmation") throw new Error(asked.status);
    expect(await deeds.bases.read!(token)).toBe(404);
    expect(await change(more, asked.gains.map(gainKey))).toMatchObject({
      status: "changed",
    });
    expect(await deeds.bases.read!(token)).toBe(200);
    const gained = await read(`&after=${start}`);
    expect(told(gained)).toContain(`access_gained ${team.base}`);

    await ok(call(token, "POST", `/tasks/${made.task}/claim`, {}), 201);
    const less = levels("read", "none", "read");
    expect(await change(less)).toMatchObject({
      status: "changed",
      summary: { readOnly: true },
    });
    expect(await deeds.projects.edit!(token)).toBe(403);
    expect(await deeds.knowledge.read!(token)).toBe(404);
    const lost = await read(`&after=${gained.nextCursor}`);
    expect(told(lost)).toContain(`access_lost ${team.teamspace}`);
    expect(told(lost).join()).not.toContain(`access_lost ${team.project}`);
    const claims = await waitFor(
      async () =>
        sql(
          `SELECT count(*) FROM app.task_claim WHERE task_id = '${made.task}'`,
        ),
      (count) => count === "0",
      30_000,
      300,
    );
    expect(claims).toBe("0");
  });

  it("refuses a level that does not exist and none at all", async () => {
    for (const [asked, refusal] of [
      [levels("none"), "no_access"],
      [levels("admin" as TokenLevel), "invalid_levels"],
    ] as const) {
      expect(
        await createApiToken(as("member"), { ...input, levels: asked }),
      ).toEqual({ status: refusal });
    }
  });
});
