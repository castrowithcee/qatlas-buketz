import { randomBytes, randomUUID } from "node:crypto";
import http from "node:http";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { z } from "zod";
import { workspaceExportSchema } from "@/lib/api/endpoints/workspace-export";
import { createApiTokenValue } from "@/lib/tokens/token";
import { loggedSince, position } from "./protokoll-daten";
import { baseUrl, psql, psqlSession, waitFor } from "./stack";

// The export of a workspace as JSON through the API: a small workspace for what it contains and a
// large one for what happens while it is downloaded. Everything is created and removed with SQL.
const run = randomBytes(4).toString("hex");
const names = [
  "owner", // sees every place of own, member of large
  "admin", // administers own without a role in any place
  "member", // reads one project and one teamspace of own, edits nothing
  "guest", // guest in own without any place
  "outsider", // owner of the other workspace
  "stranger", // member of nothing
  // Members of large with all its projects, each of whom loses something once.
  "leaver",
  "revoked",
  "removed",
] as const;
type Name = (typeof names)[number];
const ids = Object.fromEntries(names.map((n) => [n, randomUUID()])) as Record<
  Name,
  string
>;
const tokenNames = [...names, "scoped", "readOnly"] as const;
type TokenName = (typeof tokenNames)[number];
const tokens = Object.fromEntries(
  tokenNames.map((n) => [n, { id: randomUUID(), ...createApiTokenValue() }]),
) as Record<TokenName, { id: string } & ReturnType<typeof createApiTokenValue>>;

const ws = { own: randomUUID(), other: randomUUID(), large: randomUUID() };
const project = {
  open: randomUUID(),
  archived: randomUUID(),
  hidden: randomUUID(),
};
const teamspace = { open: randomUUID(), hidden: randomUUID() };
const base = { open: randomUUID(), hidden: randomUUID() };
const field = {
  who: randomUUID(),
  choice: randomUUID(),
  old: randomUUID(),
  hidden: randomUUID(),
};
const option = { on: randomUUID(), off: randomUUID() };
const sections = [randomUUID(), randomUUID()];
/** Sorted behind the others, so that it is read last. */
const last = `ffffffff-ffff-4fff-bfff-${randomBytes(5).toString("hex")}00`;
const added = `${last.slice(0, -2)}01`;
/** More than all buffers between the database and a reader that pauses. */
const LARGE_PROJECTS = 100;
const LARGE_LABEL = 500_000;

const list = (values: string[]) => values.map((v) => `'${v}'`).join(",");
const role = (level: string, key: string) =>
  `(SELECT id FROM app.role WHERE workspace_id IS NULL AND level = '${level}' AND key = '${key}')`;
function admin(sql: string) {
  const out = psqlSession("postgres", sql);
  expect(out).not.toContain("ERROR");
}

beforeAll(() => {
  const member = (workspace: string, n: Name, key: string) =>
    `('${workspace}', '${ids[n]}', ${role("workspace", key)})`;
  const at = (place: string, kind: string, n: Name, key: string) =>
    `('${place}', '${ws.own}', '${kind}', '${ids[n]}', ${role("project", key)})`;
  const tokenRow = (n: TokenName) => {
    const account = n === "scoped" || n === "readOnly" ? "owner" : n;
    const scope =
      n === "scoped"
        ? `ARRAY[]::uuid[], ARRAY['${project.open}']::uuid[]`
        : "NULL, NULL";
    return `('${tokens[n].id}', '${ids[account]}', '${n}', '${tokens[n].hash}', '${tokens[n].displayPrefix}', ${n === "readOnly"}, ${scope})`;
  };
  admin(`INSERT INTO app.auth_user (id, name, email, email_verified) VALUES
  ${names.map((n) => `('${ids[n]}', 'Name ${n}', '${n}-json-${run}@qatlas-one.test', true)`).join(",")};
INSERT INTO app.workspace (id, name) VALUES
  ('${ws.own}', 'Export/JSON ${run}'), ('${ws.other}', 'Fremd ${run}'), ('${ws.large}', 'Groß ${run}');
INSERT INTO app.workspace_member (workspace_id, user_id, role_id) VALUES
  ${[
    member(ws.own, "owner", "owner"),
    member(ws.own, "admin", "admin"),
    member(ws.own, "member", "member"),
    member(ws.own, "guest", "guest"),
    member(ws.other, "outsider", "owner"),
    member(ws.large, "owner", "owner"),
    member(ws.large, "leaver", "member"),
    member(ws.large, "revoked", "member"),
    member(ws.large, "removed", "member"),
  ].join(",")};
INSERT INTO app.api_token (id, user_id, name, token_hash, prefix, read_only, workspace_ids, project_ids) VALUES
  ${tokenNames.map(tokenRow).join(",")};

INSERT INTO app.project (id, workspace_id, name, archived_at) VALUES
  ('${project.open}', '${ws.own}', 'Offenes Projekt', NULL),
  ('${project.archived}', '${ws.own}', 'Altes Projekt', now()),
  ('${project.hidden}', '${ws.own}', 'Verborgenes Projekt', NULL);
INSERT INTO app.teamspace (id, workspace_id, name, description, archived_at) VALUES
  ('${teamspace.open}', '${ws.own}', 'Offener Teamspace', 'Wissen', NULL),
  ('${teamspace.hidden}', '${ws.own}', 'Verborgener Teamspace', '', now());
INSERT INTO app.base (id, workspace_id, name) VALUES
  ('${base.open}', '${ws.own}', 'Offene Base'), ('${base.hidden}', '${ws.own}', 'Verborgene Base');
INSERT INTO app.place_member (place_id, workspace_id, kind, user_id, role_id) VALUES
  ${[
    at(project.open, "project", "owner", "project_manager"),
    at(project.open, "project", "member", "project_viewer"),
    at(teamspace.open, "teamspace", "member", "project_viewer"),
    at(base.open, "base", "member", "project_viewer"),
  ].join(",")};
UPDATE app.project
   SET status_id = (SELECT id FROM app.project_status WHERE workspace_id = '${ws.own}' ORDER BY position LIMIT 1),
       lead_id = '${ids.owner}', start_date = '2026-01-02', target_date = '2026-03-04', color = 'teal',
       description = E'# Ziel\\n"Text"', web_links = '[{"label": "Plan", "url": "https://example.com/"}]'
 WHERE id = '${project.open}';
INSERT INTO app.project_section (id, workspace_id, project_id, name, position) VALUES
  ('${sections[1]}', '${ws.own}', '${project.open}', 'Danach', 2),
  ('${sections[0]}', '${ws.own}', '${project.open}', 'Zuerst', 1),
  (gen_random_uuid(), '${ws.own}', '${project.hidden}', 'Verborgener Abschnitt', 1);
INSERT INTO app.label (workspace_id, name, position, active, color)
  VALUES ('${ws.own}', 'Stillgelegt', 99, false, 'red');

INSERT INTO app.field_definition (id, workspace_id, project_id, name, type, archived) VALUES
  ('${field.who}', '${ws.own}', NULL, 'Prüfer', 'person', false),
  ('${field.choice}', '${ws.own}', '${project.open}', 'Auswahl', 'single_select', false),
  ('${field.old}', '${ws.own}', NULL, 'Früher', 'number', true),
  ('${field.hidden}', '${ws.own}', '${project.hidden}', 'Verborgenes Feld', 'text', false);
INSERT INTO app.field_option (id, workspace_id, definition_id, name, color, icon, position, active) VALUES
  ('${option.off}', '${ws.own}', '${field.choice}', 'Aus', 'gray', NULL, 2, false),
  ('${option.on}', '${ws.own}', '${field.choice}', 'An', 'green', 'wine', 1, true);
INSERT INTO app.project_field (workspace_id, project_id, definition_id, target, required, position, default_value) VALUES
  ('${ws.own}', '${project.open}', '${field.who}', 'task', true, 1, '"${ids.member}"'),
  ('${ws.own}', '${project.open}', '${field.choice}', 'project', false, 2, NULL);
INSERT INTO app.field_value (workspace_id, project_id, definition_id, type, account_id) VALUES
  ('${ws.own}', '${project.open}', '${field.who}', 'person', '${ids.member}');
INSERT INTO app.field_value (workspace_id, project_id, definition_id, type, option_id) VALUES
  ('${ws.own}', '${project.open}', '${field.choice}', 'single_select', '${option.off}');
INSERT INTO app.field_value (workspace_id, project_id, definition_id, type, number_value) VALUES
  ('${ws.own}', '${project.open}', '${field.old}', 'number', 1.5);
INSERT INTO app.instructions (workspace_id, project_id) VALUES ('${ws.own}', NULL), ('${ws.own}', '${project.open}'), ('${ws.own}', '${project.hidden}');
INSERT INTO app.instructions (agent_id) SELECT agent_id FROM app.api_token WHERE id = '${tokens.owner.id}';
UPDATE app.instructions SET text = CASE WHEN project_id = '${project.open}' THEN 'Kurz' WHEN project_id IS NULL THEN 'Deutsch' ELSE 'Verborgene Regel' END
 WHERE workspace_id = '${ws.own}';
UPDATE app.instructions SET text = 'Nur für den Agent' WHERE workspace_id IS NULL
   AND agent_id = (SELECT agent_id FROM app.api_token WHERE id = '${tokens.owner.id}');

INSERT INTO app.project (id, workspace_id, name, web_links)
  SELECT id, '${ws.large}', 'Groß',
         jsonb_build_array(jsonb_build_object('label', repeat('x', ${LARGE_LABEL}), 'url', 'https://example.com/'))
    FROM (SELECT gen_random_uuid() AS id FROM generate_series(2, ${LARGE_PROJECTS})
          UNION ALL SELECT '${last}') p;
UPDATE app.project SET name = 'Letztes Projekt' WHERE id = '${last}';
INSERT INTO app.place_member (place_id, workspace_id, kind, user_id, role_id)
  SELECT p.id, p.workspace_id, 'project', m.user_id, ${role("project", "project_viewer")}
    FROM app.project p, app.workspace_member m
   WHERE p.workspace_id = '${ws.large}' AND m.workspace_id = p.workspace_id AND m.user_id <> '${ids.owner}';`);
});

afterAll(() => {
  admin(`DELETE FROM app.workspace WHERE id IN (${list(Object.values(ws))});
DELETE FROM app.auth_user WHERE id IN (${list(Object.values(ids))});`);
});

const path = (workspace: string) => `/api/v1/workspaces/${workspace}/export`;
const send = (workspace: string, who: TokenName, method = "GET") =>
  fetch(new URL(path(workspace), baseUrl), {
    method,
    headers: { Authorization: `Bearer ${tokens[who].token}` },
  });

type Exported = z.infer<typeof workspaceExportSchema>;
/** For a token there is none, see export-chat.test.ts. */
const WITHOUT_CHAT = { chatChannels: null, directMessages: true };
async function exported(who: TokenName) {
  const response = await send(ws.own, who);
  const text = await response.text();
  expect(response.status, text).toBe(200);
  // The names of what the schema does not know are missing after parsing.
  const raw = JSON.parse(text);
  expect(workspaceExportSchema.parse(raw)).toEqual(raw);
  return { response, text, document: raw as Exported };
}

describe("the content", () => {
  it("is everything that the owner of a workspace sees", async () => {
    const before = Date.now();
    const { response, document, text } = await exported("owner");
    expect(response.headers.get("content-type")).toContain("application/json");
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(response.headers.get("x-content-type-options")).toBe("nosniff");
    expect(response.headers.get("content-disposition")).toContain(
      `Export-JSON%20${run}-Export.json`,
    );
    expect(document).toMatchObject({
      format: "qatlas-one-workspace",
      formatVersion: 1,
      workspace: {
        id: ws.own,
        name: `Export/JSON ${run}`,
        instructions: "Deutsch",
      },
      exportedBy: { id: ids.owner, name: "Name owner" },
      notIncluded: { projects: 0, teamspaces: 0, bases: 0 },
      // What is in them is told by export-json-bases.test.ts.
      bases: [
        { id: base.open, name: "Offene Base", document: { tables: [] } },
        { id: base.hidden, name: "Verborgene Base" },
      ],
    });
    expect(Math.abs(Date.parse(document.asOf) - before)).toBeLessThan(60_000);

    expect(document.projects.map(({ id }) => id)).toEqual(
      Object.values(project).sort(),
    );
    const status = psql(
      "postgres",
      `SELECT id FROM app.project_status WHERE workspace_id = '${ws.own}' ORDER BY position LIMIT 1`,
    );
    const [statusListId, typeListId] = psql(
      "postgres",
      `SELECT concat_ws(' ', app.first_status_list('${ws.own}'), app.first_type_list('${ws.own}'))`,
    ).split(" ");
    expect(document.projects.find(({ id }) => id === project.open)).toEqual({
      id: project.open,
      name: "Offenes Projekt",
      code: "OP",
      hidesShortIds: false,
      archived: false,
      statusId: status,
      ...{ statusListId, typeListId },
      lead: { id: ids.owner, name: "Name owner" },
      startDate: "2026-01-02",
      targetDate: "2026-03-04",
      color: "teal",
      description: '# Ziel\n"Text"',
      webLinks: [{ label: "Plan", url: "https://example.com/" }],
      responsibleGroup: null,
      sharing: "editors",
      historyAccess: "editors",
      instructions: "Kurz",
      symbol: null,
      customFields: {
        [field.who]: { id: ids.member, name: "Name member" },
        [field.choice]: option.off,
        [field.old]: 1.5,
      },
      sections: [
        { id: sections[0], name: "Zuerst" },
        { id: sections[1], name: "Danach" },
      ],
      fields: [
        {
          id: expect.any(String),
          fieldId: field.who,
          target: "task",
          required: true,
          alwaysShown: false,
          defaultValue: { id: ids.member, name: "Name member" },
        },
        {
          id: expect.any(String),
          fieldId: field.choice,
          target: "project",
          required: false,
          alwaysShown: false,
          defaultValue: null,
        },
      ],
    });
    expect(
      document.projects.find(({ id }) => id === project.archived),
    ).toMatchObject({ archived: true, sections: [], fields: [] });
    expect(document.teamspaces).toEqual([
      {
        id: teamspace.open,
        name: "Offener Teamspace",
        description: "Wissen",
        archived: false,
        responsibleGroup: null,
        symbol: null,
      },
      expect.objectContaining({ id: teamspace.hidden, archived: true }),
    ]);

    expect(document.fields.map(({ id }) => id).sort()).toEqual(
      Object.values(field).sort(),
    );
    const definition = (id: string) =>
      document.fields.find((found) => found.id === id);
    expect(definition(field.old)).toMatchObject({ archived: true });
    expect(definition(field.choice)).toEqual({
      id: field.choice,
      projectId: project.open,
      name: "Auswahl",
      description: "",
      type: "single_select",
      archived: false,
      options: [
        {
          id: option.on,
          name: "An",
          color: "green",
          icon: "wine",
          active: true,
        },
        {
          id: option.off,
          name: "Aus",
          color: "gray",
          icon: null,
          active: false,
        },
      ],
    });
    expect(
      document.catalogs.statuses.map((entry) => entry.color),
    ).not.toContain(undefined);
    for (const [catalog, table] of [
      ["statuses", "task_status"],
      ["task-types", "task_type"],
      ["labels", "label"],
      ["project-statuses", "project_status"],
    ] as const) {
      expect(
        document.catalogs[catalog].map((entry) => entry.id).join(","),
        catalog,
      ).toBe(
        psql(
          "postgres",
          `SELECT string_agg(id::text, ',' ORDER BY position, id) FROM app.${table} WHERE workspace_id = '${ws.own}'`,
        ),
      );
    }
    // Every label counts as a page type, with the id of the type it once was, or its own. In front stands the one of
    // pages without a label.
    expect(
      document.catalogs["page-types"].map((entry) => entry.id).join(","),
    ).toBe(
      psql(
        "postgres",
        `SELECT '00000000-0000-0000-0000-000000000000,' || string_agg(COALESCE((SELECT t.id FROM app.page_type t WHERE t.label_id = l.id ORDER BY t.created_at, t.id LIMIT 1), l.id)::text, ',' ORDER BY l.position, l.id)
           FROM app.label l WHERE l.workspace_id = '${ws.own}'`,
      ),
    );
    expect(document.catalogs.labels).toContainEqual(
      expect.objectContaining({ name: "Stillgelegt", active: false }),
    );
    expect(text).not.toContain("@qatlas-one.test");
    expect(text).not.toContain("Nur für den Agent");
  });

  const hiddenFrom = (text: string, places: string[]) => {
    for (const id of [...places, base.hidden]) expect(text).not.toContain(id);
    expect(text).not.toContain("@qatlas-one.test");
    expect(text).not.toMatch(/Verborgene/);
  };

  it("is for a member what it reads, the rest only as numbers", async () => {
    const { document, text } = await exported("member");
    expect(document.notIncluded).toEqual({
      projects: 2,
      teamspaces: 1,
      bases: 1,
      ...WITHOUT_CHAT,
    });
    expect(document.bases.map(({ id }) => id)).toEqual([base.open]);
    expect(document.projects).toHaveLength(1);
    // Settings are for those who manage the project.
    expect(document.projects[0]).toMatchObject({
      id: project.open,
      sharing: null,
      historyAccess: null,
    });
    expect(document.teamspaces.map(({ id }) => id)).toEqual([teamspace.open]);
    hiddenFrom(text, [project.archived, project.hidden, teamspace.hidden]);
    expect(text).not.toContain(field.hidden);
  });

  it("holds no place for an admin or a guest without a role there", async () => {
    for (const who of ["admin", "guest"] as const) {
      const { document, text } = await exported(who);
      expect(document.projects).toEqual([]);
      expect(document.teamspaces).toEqual([]);
      expect(document.bases).toEqual([]);
      expect(document.notIncluded).toEqual({
        projects: 3,
        teamspaces: 2,
        bases: 2,
        ...WITHOUT_CHAT,
      });
      expect(document.fields.map(({ id }) => id).sort()).toEqual(
        [field.who, field.old].sort(),
      );
      hiddenFrom(text, [
        ...Object.values(project),
        ...Object.values(teamspace),
        base.open,
      ]);
    }
  });

  it("follows the restriction of a token", async () => {
    const { document, text } = await exported("scoped");
    expect(document.projects.map(({ id }) => id)).toEqual([project.open]);
    expect(document.notIncluded).toEqual({
      projects: 2,
      teamspaces: 2,
      bases: 2,
      ...WITHOUT_CHAT,
    });
    hiddenFrom(text, [
      project.archived,
      project.hidden,
      ...Object.values(teamspace),
      base.open,
    ]);
    expect((await exported("readOnly")).document.projects).toHaveLength(3);
    // The workspace of the token itself, but not one of its places.
    expect((await send(ws.large, "scoped")).status).toBe(404);
  });

  it("does not exist for others, like the workspace itself", async () => {
    for (const who of ["outsider", "stranger"] as const) {
      const known = await fetch(
        new URL(`/api/v1/workspaces/${ws.own}/projects`, baseUrl),
        { headers: { Authorization: `Bearer ${tokens[who].token}` } },
      );
      const refused = await send(ws.own, who);
      expect(refused.status).toBe(404);
      expect(await refused.json()).toEqual(await known.json());
    }
    expect((await send(randomUUID(), "owner")).status).toBe(404);
    // Numbers are for members alone, also below the operation.
    const counts = (who: Name) =>
      psqlSession(
        "buketz_app",
        `BEGIN;
SELECT set_config('buketz.acting_account', '${ids[who]}', true) IS NULL;
SELECT projects, teamspaces, bases FROM app.places_left_out('${ws.own}');
ROLLBACK;`,
      )
        .split("\n")
        .pop();
    expect(counts("outsider")).toBe("0|0|0");
    expect(counts("guest")).toBe("3|2|2");
  });
});

/** A download that has begun and waits: the rest is only read when asked for. */
async function begin(who: TokenName) {
  const response = await new Promise<http.IncomingMessage>(
    (resolve, reject) => {
      http
        .get(new URL(path(ws.large), baseUrl), {
          headers: {
            Authorization: `Bearer ${tokens[who].token}`,
            // Compressed, all of it would fit into the buffers.
            "Accept-Encoding": "identity",
          },
        })
        .on("response", resolve)
        .on("error", reject);
    },
  );
  // Kept for whoever reads on. Without a listener the error would end the process.
  response.on("error", () => {});
  return {
    status: response.statusCode,
    leave: () => response.destroy(),
    /** Whether all of it arrived, what is known of its end. */
    rest: () =>
      new Promise<{ complete: boolean; tail: string; size: number }>(
        (resolve) => {
          let tail = "";
          let size = 0;
          response.setEncoding("utf8");
          response.on("data", (chunk: string) => {
            size += chunk.length;
            // Longer than the last project.
            tail = (tail + chunk).slice(-2 * LARGE_LABEL);
          });
          response.on("close", () =>
            resolve({ complete: response.complete, tail, size }),
          );
        },
      ),
  };
}

/** HEAD opens and closes an export of its own. */
const free = (who: TokenName) =>
  waitFor(
    async () => (await send(ws.large, who, "HEAD")).status,
    (status) => status === 200,
    20_000,
    1_000,
  );

describe("while it is downloaded", () => {
  it("stays the state of its beginning", async () => {
    const download = await begin("owner");
    expect(download.status).toBe(200);
    admin(`UPDATE app.project SET name = 'Umbenannt' WHERE id = '${last}';
INSERT INTO app.project (id, workspace_id, name) VALUES ('${added}', '${ws.large}', 'Neu dabei');`);
    const { complete, tail, size } = await download.rest();
    admin(`DELETE FROM app.project WHERE id = '${added}';
UPDATE app.project SET name = 'Letztes Projekt' WHERE id = '${last}';`);
    expect(complete).toBe(true);
    expect(size).toBeGreaterThan(LARGE_PROJECTS * LARGE_LABEL);
    expect(tail).toContain(`"id":"${last}","name":"Letztes Projekt"`);
    expect(tail).not.toContain(added);
    expect(tail).toMatch(/\}$/);
  });

  it("is the only one of its account and one of a few of all", async () => {
    expect(await free("owner")).toBe(200);
    const before = position();
    const downloads = [await begin("owner")];
    const refused = await send(ws.own, "readOnly");
    expect(refused.status).toBe(429);
    expect(refused.headers.get("retry-after")).toBe("30");
    expect((await refused.json()).error).toMatchObject({
      code: "rate_limited",
      limit: { name: "concurrent_exports", value: 1, retryAfter: 30 },
    });
    await exported("member");

    downloads.push(await begin("leaver"), await begin("revoked"));
    expect(downloads.map(({ status }) => status)).toEqual([200, 200, 200]);
    const full = await send(ws.large, "removed");
    expect(full.status).toBe(503);
    expect(full.headers.get("retry-after")).toBe("30");

    // Whoever goes away leaves the place to others.
    for (const { leave } of downloads) leave();
    for (const who of ["owner", "leaver", "revoked", "removed"] as const) {
      expect(await free(who), who).toBe(200);
    }
    // HEAD holds nothing.
    expect((await send(ws.large, "owner", "HEAD")).status).toBe(200);

    // The audit log keeps those that were left half way, and neither the refused ones nor HEAD.
    const told = loggedSince(ws.large, before);
    const objects = (who: Name) =>
      told.filter(({ account }) => account === ids[who]).length;
    expect(
      (["owner", "leaver", "revoked", "removed"] as const).map(objects),
    ).toEqual([LARGE_PROJECTS, LARGE_PROJECTS, LARGE_PROJECTS, 0]);
    expect(
      new Set(loggedSince(ws.own, before).map(({ account }) => account)),
    ).toEqual(new Set([ids.member]));
  });

  it.each([
    [
      "leaver",
      "a place",
      `DELETE FROM app.place_member WHERE place_id = '${last}' AND user_id = '${ids.leaver}'`,
    ],
    [
      "revoked",
      "the token",
      `UPDATE app.api_token SET revoked_at = now() WHERE id = '${tokens.revoked.id}'`,
    ],
    [
      "removed",
      "the workspace",
      `DELETE FROM app.workspace_member WHERE workspace_id = '${ws.large}' AND user_id = '${ids.removed}'`,
    ],
  ] as const)("breaks off when %s loses %s", async (who, _what, change) => {
    const download = await begin(who);
    expect(download.status).toBe(200);
    admin(`${change};`);
    const { complete, tail } = await download.rest();
    expect(complete).toBe(false);
    expect(tail).not.toContain(last);
    expect(tail).not.toContain("Letztes Projekt");
    expect(await free("owner")).toBe(200);
  });
});
