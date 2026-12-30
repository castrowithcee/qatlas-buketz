import { randomUUID } from "node:crypto";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { BUILT_INS, type BuiltIn } from "@/lib/templates/built-in";
import {
  builtInTemplateId,
  listBuiltInSwitches,
  switchBuiltIn,
} from "@/lib/templates/built-in/lookup";
import type { PlacePart } from "@/lib/templates/parts";
import { targetsOf } from "@/lib/templates/relink";
import { isPlaceTemplate } from "@/lib/templates/rules";
import { createApiTokenValue } from "@/lib/tokens/token";
import {
  acting,
  actor,
  admin,
  call,
  ids,
  newPage,
  ok,
  setRole,
  setUp,
  signedIn,
  sql,
  status,
  team,
  tearDown,
  ws,
  type Doc,
  type Name,
} from "./persoenlicher-bereich-daten";
import { baseUrl, waitFor } from "./stack";

// The templates that come with the app: that each of them makes what is in it, also for a member who administers
// nothing and in a workspace without anything, who sees them, that nobody changes them, and the switch of a workspace,
// whose operations run through psql-db.ts. The friend is a member who sees no place, the outsider owns a workspace in
// which there is nothing.
vi.mock("@/lib/db", async () => import("./psql-db"));

type Listed = Doc & { name: string; kind: string; builtIn: boolean };
type Made = {
  kind: string;
  id: string;
  pages: number;
  tasks?: number;
  /** Of a base. */
  entries?: number;
  files: number;
  omitted?: object[];
};
type Who = Name | { token: string };

const ORIGIN = new URL(baseUrl).origin;
const idOf = (template: BuiltIn, workspace = ws.own) =>
  builtInTemplateId(workspace, template);
const named = (kind: BuiltIn["kind"]) =>
  BUILT_INS.find((template) => template.kind === kind)!;
const list = async (who: Who, query = "", workspace = ws.own) =>
  (
    await ok<{ data: Listed[]; nextCursor: string | null }>(
      call(who, "GET", `/workspaces/${workspace}/templates?limit=100${query}`),
    )
  ).data;
const apply = (template: string, body: object, who: Who = "member") =>
  call(who, "POST", `/templates/${template}/use`, body);
/** In the browser, because no token writes the instructions of a project. */
const applyInPerson = (cookie: string, template: string, body: object) =>
  fetch(new URL(`/api/v1/templates/${template}/use`, baseUrl), {
    method: "POST",
    headers: {
      ...{ Cookie: cookie, Origin: ORIGIN },
      "Content-Type": "application/json",
      "Idempotency-Key": randomUUID(),
    },
    body: JSON.stringify(body),
  });
const switchTo = (template: BuiltIn, isOn: boolean, who: Name = "owner") =>
  switchBuiltIn(actor(who), ws.own, { id: template.id, isOn });
const secure = (who: Name) =>
  admin(`INSERT INTO app.auth_two_factor (secret, backup_codes, user_id, verified) VALUES ('s', 'b', '${ids[who]}', true);
UPDATE app.auth_user SET two_factor_enabled = true WHERE id = '${ids[who]}';`);
const byText = (rows: unknown[]) =>
  rows.map((row) => JSON.stringify(row)).sort();
const rowsOf = (statement: string) =>
  JSON.parse(
    sql(`SELECT COALESCE(json_agg(r.it), '[]') FROM (${statement}) r (it)`),
  ) as unknown[];

type Drawn = { type: string; text?: unknown };
const textsOn = (elements: Drawn[]) =>
  byText(elements.map(({ type, text = "" }) => [type, text]));
const entryCount = (parts: BuiltIn["parts"]) =>
  parts.reduce(
    (sum, part) => sum + (part.kind === "base_entries" ? part.count : 0),
    0,
  );

/** Compares what the account has made with the parts of the template. For what is in a base see built-in-bases.test.ts. */
async function expectWhole({ kind, parts }: BuiltIn, made: Made, who: Name) {
  const titles = new Map(parts.map(({ id, title }) => [id, title]));
  const above = (id: string | null) => (id === null ? null : titles.get(id));
  const pages = parts.filter((part) => part.kind === "page");
  const tasks = parts.filter((part) => part.kind === "task");
  const boards = parts.filter((part) => part.kind === "board");
  const place = parts.find(
    (part): part is PlacePart =>
      part.kind === "project" || part.kind === "teamspace",
  )?.place;
  const sections = new Map(
    place?.project?.sections.map(({ id, name }) => [id, name]),
  );
  expect(made).toMatchObject({ kind, pages: pages.length, files: 0 });
  if (isPlaceTemplate(kind)) {
    expect(made).toMatchObject({
      ...{ tasks: tasks.length, entries: entryCount(parts), omitted: [] },
    });
  }

  const its = isPlaceTemplate(kind)
    ? `SELECT id FROM app.page WHERE place_id = '${made.id}'`
    : `WITH RECURSIVE down (id) AS (SELECT '${made.id}'::uuid UNION ALL
         SELECT p.id FROM app.page p JOIN down ON p.parent_id = down.id) SELECT id FROM down`;
  if (kind !== "board") {
    expect(
      byText(
        rowsOf(`SELECT json_build_array(p.title, (SELECT u.title FROM app.page u WHERE u.id = p.parent_id AND u.id IN (${its})))
                  FROM app.page p WHERE p.id IN (${its})`),
      ),
    ).toEqual(byText(pages.map((it) => [it.title, above(it.parentId)])));
  }
  expect(
    byText(
      rowsOf(
        `SELECT to_json(b.name) FROM app.board b WHERE '${made.id}' IN (b.place_id, b.id)`,
      ),
    ),
  ).toEqual(byText(boards.map(({ title }) => title)));
  if (kind === "board") {
    const content = await call(who, "GET", `/boards/${made.id}/content`);
    const { elements } = (await content.json()) as { elements: Drawn[] };
    expect(textsOn(elements)).toEqual(textsOn(boards[0]!.elements));
  }
  expect(
    byText(
      rowsOf(`SELECT json_build_object(
        'title', t.title, 'priority', t.priority, 'milestone', t.milestone,
        'section', (SELECT s.name FROM app.project_section s WHERE s.id = tp.section_id),
        'parent', (SELECT p.title FROM app.task_parent h JOIN app.task p ON p.id = h.parent_id WHERE h.task_id = t.id),
        'waits', (SELECT count(*) FROM app.task_dependency d WHERE d.task_id = t.id))
        FROM app.task_project tp JOIN app.task t ON t.id = tp.task_id WHERE tp.project_id = '${made.id}'`),
    ),
  ).toEqual(
    byText(
      tasks.map((it) => ({
        ...{ title: it.title, priority: it.priority, milestone: it.milestone },
        section: it.section === null ? null : sections.get(it.section),
        parent: above(it.parentId),
        waits: it.blockedBy.length,
      })),
    ),
  );
  if (place?.project) {
    expect(
      rowsOf(
        `SELECT to_json(name) FROM app.saved_view WHERE project_id = '${made.id}' ORDER BY position`,
      ),
    ).toEqual(place.project.views.map(({ name }) => name));
    expect(
      sql(`SELECT text FROM app.instructions WHERE project_id = '${made.id}'`),
    ).toBe(place.project.instructions);
  }

  // Every reference leads to something new, and none has become a text.
  const texts = [
    sql(`SELECT concat(p.description, (SELECT string_agg(t.description, ' ') FROM app.task t
           JOIN app.task_project tp ON tp.task_id = t.id WHERE tp.project_id = p.id))
           FROM app.project p WHERE p.id = '${made.id}'`),
  ];
  for (const id of kind === "board"
    ? []
    : rowsOf(`SELECT to_json(x.id) FROM (${its}) x`)) {
    const content = await call(who, "GET", `/pages/${id}/content?format=json`);
    expect(content.status).toBe(200);
    texts.push(await content.text());
  }
  for (const text of texts) {
    expect(text).not.toContain("nicht übernommen");
    for (const { id } of parts) expect(text).not.toContain(id);
  }
}

let area = "";

beforeAll(async () => {
  setUp();
  setRole("member", "project_manager", team.teamspace);
  secure("owner");
  area = (
    await ok(call("friend", "PUT", `/workspaces/${ws.own}/personal-area`))
  ).id;
});
beforeEach(() => {
  sql(
    `DELETE FROM app.rate_limit_counter WHERE split_part(key, ':', 2) IN
  (SELECT id::text FROM app.api_token WHERE user_id = ANY ('{${Object.values(ids).join(",")}}'))`,
  );
});
afterEach(() => {
  admin(
    `DELETE FROM app.built_in_template_off WHERE workspace_id = '${ws.own}';
DELETE FROM app.template WHERE workspace_id = '${ws.own}';`,
  );
});
afterAll(tearDown);

describe("each built-in template", () => {
  const each = BUILT_INS.map((template) => [template.name, template] as const);

  it.each(each)(
    "%s is made whole by a member who administers nothing",
    async (_, template) => {
      const made = await ok<Made>(
        applyInPerson(
          signedIn("friend"),
          idOf(template),
          isPlaceTemplate(template.kind)
            ? { name: template.name }
            : { personalId: area },
        ),
        201,
      );
      await expectWhole(template, made, "friend");
    },
  );

  it.each(each.filter(([, { kind }]) => kind === "board"))(
    "%s is made whole in a project",
    async (_, template) => {
      const made = await ok<Made>(
        apply(idOf(template), { projectId: team.project }),
        201,
      );
      await expectWhole(template, made, "member");
    },
  );

  it.each(each.filter(([, { kind }]) => isPlaceTemplate(kind)))(
    "%s is made whole in a workspace that nobody has set up",
    async (_, template) => {
      const made = await ok<Made>(
        applyInPerson(
          signedIn("outsider"),
          builtInTemplateId(ws.other, template),
          { name: template.name },
        ),
        201,
      );
      await expectWhole(template, made, "outsider");
    },
  );

  it.each(each)("%s can be looked at", async (_, template) => {
    const { id, kind, name, description, version, parts } = {
      ...template,
      id: idOf(template),
    };
    const shown = parts.filter(
      (it) => it.kind === "page" || it.kind === "board",
    );
    const tasks = parts.filter((it) => it.kind === "task");
    const tables = parts.flatMap((it) =>
      it.kind === "base" ? it.base.tables : [],
    );
    const apps = parts.filter((it) => it.kind === "base_app");
    const entries = entryCount(parts);
    expect(await ok(call("friend", "GET", `/templates/${id}`))).toEqual({
      ...{ id, workspaceId: ws.own, kind, name, description, version },
      ...{ builtIn: true, parts: shown.length, tasks: tasks.length, files: 0 },
      ...{ withSubpages: true, leavesOut: [], createdBy: null },
      ...{ createdByAgent: false, createdAt: null, savedAt: null },
      ...{ mayChange: false, mayReplace: false },
      ...{ tables: tables.length, apps: apps.length, entries },
      withEntries: entries > 0,
      structure: tables.map(({ id, name, description, fields }) => ({
        ...{ id, name, description },
        fields: fields.map(({ id, name, type }) => ({ id, name, type })),
      })),
      appOutline: apps.map(({ id, title: name, description }) => ({
        ...{ id, name, description },
      })),
      outline: shown.map(({ id, kind, parentId, title }) => ({
        ...{ id, kind, parentId, title },
      })),
    });

    const seen: Doc[] = [];
    let cursor: string | null = "";
    while (cursor !== null) {
      const page: { data: Doc[]; nextCursor: string | null } = await ok(
        call(
          "friend",
          "GET",
          `/templates/${id}/tasks?limit=3${cursor && `&cursor=${encodeURIComponent(cursor)}`}`,
        ),
      );
      seen.push(...page.data);
      cursor = page.nextCursor;
    }
    expect(seen).toEqual(
      tasks.map(({ id, parentId, title }) => ({ id, parentId, title })),
    );

    for (const part of shown) {
      const what = part.kind === "page" ? "content?format=html" : "svg";
      const answer = await call(
        "friend",
        "GET",
        `/templates/${id}/parts/${part.id}/${what}`,
      );
      const text = await answer.text();
      expect(answer.status, text).toBe(200);
      // What it refers to in the template has its title.
      for (const target of targetsOf(part)) {
        const { title } = parts.find((it) => it.id === target.id)!;
        expect(text).toContain(title.replaceAll("&", "&amp;"));
      }
    }
    expect(
      await status(
        call("friend", "GET", `/templates/${id}/parts/${randomUUID()}/content`),
      ),
    ).toBe(404);
  });
});

describe("a built-in template", () => {
  it("lets an empty page begin", async () => {
    const template = named("page");
    const page = await ok(
      call(
        "member",
        "POST",
        `/teamspaces/${team.teamspace}/pages`,
        newPage("Ohne Titel"),
      ),
      201,
    );
    const made = await ok<Made>(
      apply(idOf(template), { pageId: page.id }),
      201,
    );
    expect(made.id).toBe(page.id);
    await expectWhole(template, made, "member");
  });

  it("is made by the worker too", async () => {
    // Small enough for the request, so the order is the one that a large one would leave.
    const template = named("project");
    const [use, name] = [randomUUID(), "Vom Worker"];
    admin(`BEGIN;
INSERT INTO app.template_use (id, workspace_id, template_id, kind, name, created_by)
  VALUES ('${use}', '${ws.own}', '${idOf(template)}', 'project', '${name}', '${ids.friend}');
INSERT INTO app.job (type, payload, max_attempts)
  VALUES ('templates.use', '${JSON.stringify({ actor: { accountId: ids.friend }, useId: use })}', 3);
COMMIT;`);
    const ended = await waitFor(
      async () =>
        sql(
          `SELECT concat_ws(' ', status, reason) FROM app.template_use WHERE id = '${use}'`,
        ),
      (state) => state !== "pending",
      60_000,
      500,
    );
    expect(ended).toBe("done");
    const made = JSON.parse(
      sql(`SELECT result FROM app.template_use WHERE id = '${use}'`),
    ) as Made;
    await expectWhole(template, { ...made, kind: "project" }, "friend");
  });

  it("is listed by name among the saved ones, with an id of its own in each workspace", async () => {
    const { id: page } = await ok(
      call(
        "member",
        "POST",
        `/teamspaces/${team.teamspace}/pages`,
        newPage("Mm"),
      ),
      201,
    );
    const saved = await ok(
      call("member", "POST", `/workspaces/${ws.own}/templates`, {
        ...{ pageId: page, name: "Mm", description: "Etwas Eigenes" },
      }),
      201,
    );
    const all = await list("friend");
    expect(all).toHaveLength(BUILT_INS.length + 1);
    expect(all).toEqual(
      expect.arrayContaining([
        ...BUILT_INS.map((template) => ({
          ...{ id: idOf(template), kind: template.kind, name: template.name },
          description: template.description,
          ...{ builtIn: true, version: template.version },
        })),
        {
          ...{ id: saved.id, kind: "page", name: "Mm" },
          ...{ description: "Etwas Eigenes", builtIn: false, version: 1 },
        },
      ]),
    );
    const parts: Listed[] = [];
    let cursor: string | null = "";
    while (cursor !== null) {
      const next: { data: Listed[]; nextCursor: string | null } = await ok(
        call(
          "friend",
          "GET",
          `/workspaces/${ws.own}/templates?limit=2${cursor && `&cursor=${encodeURIComponent(cursor)}`}`,
        ),
      );
      parts.push(...next.data);
      cursor = next.nextCursor;
    }
    expect(parts).toEqual(all);
    for (const { kind, name, description } of BUILT_INS) {
      const ofKind = await list("friend", `&kind=${kind}`);
      expect(ofKind.every((it) => it.kind === kind)).toBe(true);
      const words = encodeURIComponent(description.slice(0, 200));
      expect(await list("friend", `&search=${words}`)).toMatchObject([
        { name },
      ]);
    }

    const elsewhere = await list("outsider", "", ws.other);
    expect(elsewhere).toHaveLength(BUILT_INS.length);
    const here = new Set(all.map(({ id }) => id));
    expect(elsewhere.filter(({ id }) => here.has(id))).toEqual([]);
  });

  it("is no template of the export", async () => {
    const exported = await ok<{ templates: object[] }>(
      waitFor(
        () => call("friend", "GET", `/workspaces/${ws.own}/export`),
        (answer) => answer.status !== 429 && answer.status !== 503,
        60_000,
        500,
      ),
    );
    expect(exported.templates).toEqual([]);
  });

  it("is changed, replaced and deleted by nobody", async () => {
    for (const template of BUILT_INS) {
      const at = `/templates/${idOf(template)}`;
      const { version } = template;
      for (const who of ["member", "owner"] as const) {
        for (const answer of [
          call(who, "PATCH", at, { version, name: "Anders" }),
          call(who, "POST", `${at}/replace`, { version }),
          call(who, "DELETE", at, undefined, { "If-Match": String(version) }),
        ]) {
          const response = await answer;
          const text = await response.text();
          expect(response.status, text).toBe(403);
          expect(text).toContain("comes with the app");
        }
      }
    }
    expect(await list("friend")).toHaveLength(BUILT_INS.length);
  });

  it("is there only for who sees the saved ones and used only by who may make such a thing", async () => {
    const [page, project] = [idOf(named("page")), idOf(named("project"))];
    expect(await list("guest")).toEqual([]);
    for (const who of ["guest", "outsider", "instance"] as const) {
      for (const answer of [
        call(who, "GET", `/templates/${page}`),
        call(who, "GET", `/templates/${project}/tasks`),
        call(who, "DELETE", `/templates/${page}`, undefined, {
          "If-Match": "1",
        }),
        apply(page, { projectId: team.project }, who),
        apply(project, { name: "X" }, who),
      ]) {
        expect(await status(answer), who).toBe(404);
      }
    }
    // The id in the file is the one of no workspace.
    expect(
      await status(call("member", "GET", `/templates/${named("page").id}`)),
    ).toBe(404);
    expect(
      await status(apply(page, { projectId: team.project }, "admin")),
    ).toBe(403);
    expect(await status(apply(page, { name: "X" }))).toBe(400);
    expect(await status(apply(project, { projectId: team.project }))).toBe(400);
  });

  it("follows the levels of a token like a saved one", async () => {
    const tokenWith = (projects: string, knowledge: string) => {
      const value = createApiTokenValue();
      const isReading = [projects, knowledge].every(
        (level) => level === "none" || level === "read",
      );
      admin(`INSERT INTO app.api_token (user_id, name, token_hash, prefix, read_only, projects_level, knowledge_level, bases_level)
  VALUES ('${ids.member}', 'Vorlagen', '${value.hash}', '${value.displayPrefix}', ${isReading}, '${projects}', '${knowledge}', 'none');`);
      return { token: value.token };
    };
    const kinds = async (who: Who) =>
      [...new Set((await list(who)).map(({ kind }) => kind))].sort();
    expect(await kinds(tokenWith("manage", "none"))).toEqual(["project"]);
    expect(await kinds(tokenWith("none", "read"))).toEqual(["teamspace"]);
    const editing = tokenWith("edit", "edit");
    expect(await kinds(editing)).toEqual([
      ...["board", "page", "project", "teamspace"],
    ]);
    const project = idOf(named("project"));
    expect(await status(apply(project, { name: "X" }, editing))).toBe(403);
    await ok(
      apply(idOf(named("page")), { projectId: team.project }, editing),
      201,
    );
  });
});

describe("the switch of a workspace", () => {
  it("takes a template away for everybody there until it is on again", async () => {
    for (const template of [named("page"), named("project")]) {
      const id = idOf(template);
      expect(await switchTo(template, false)).toEqual({ status: "changed" });
      expect((await list("friend")).map((it) => it.id)).not.toContain(id);
      const [part] = template.parts;
      const body = isPlaceTemplate(template.kind)
        ? { name: "X" }
        : { projectId: team.project };
      for (const who of ["member", "owner"] as const) {
        for (const answer of [
          call(who, "GET", `/templates/${id}`),
          call(who, "GET", `/templates/${id}/tasks`),
          call(who, "GET", `/templates/${id}/parts/${part!.id}/content`),
          apply(id, body, who),
        ]) {
          expect(await status(answer)).toBe(404);
        }
      }
      // Nowhere else, and whoever administers it still finds the switch.
      expect(await list("outsider", "", ws.other)).toHaveLength(
        BUILT_INS.length,
      );
      const switches = await listBuiltInSwitches(actor("owner"), ws.own);
      expect(switches).toMatchObject({ status: "ok" });
      expect(
        "templates" in switches &&
          switches.templates.filter(({ isOn }) => !isOn).map((it) => it.id),
      ).toEqual([template.id]);

      expect(await switchTo(template, true)).toEqual({ status: "changed" });
      expect((await list("friend")).map((it) => it.id)).toContain(id);
    }
    expect(
      sql(
        `SELECT count(*) FROM app.built_in_template_off WHERE workspace_id = '${ws.own}'`,
      ),
    ).toBe("0");
  });

  it("is only for who administers the settings, in person with a second factor", async () => {
    const template = named("page");
    const { id } = template;
    expect(await switchTo(template, false, "member")).toEqual({
      status: "forbidden",
    });
    expect(await switchTo(template, false, "outsider")).toEqual({
      status: "not_found",
    });
    expect(await switchTo(template, false, "admin")).toEqual({
      status: "totp_required",
    });
    const tokenId = sql(
      `SELECT id FROM app.api_token WHERE user_id = '${ids.owner}' LIMIT 1`,
    );
    const agent = { ...actor("owner"), tokenId };
    expect(await switchBuiltIn(agent, ws.own, { id, isOn: false })).toEqual({
      status: "forbidden",
    });
    expect(
      await switchBuiltIn(actor("owner"), ws.own, {
        ...{ id: randomUUID(), isOn: false },
      }),
    ).toEqual({ status: "unknown_template" });
    expect(await listBuiltInSwitches(actor("member"), ws.own)).toEqual({
      status: "forbidden",
    });
    for (const who of ["member", "admin", "guest", "outsider"] as const) {
      expect(
        acting(
          who,
          `SELECT app.switch_built_in_template('${ws.own}', '${id}', false);`,
        ),
        who,
      ).toContain("only an admin of the workspace");
    }
    for (const statement of [
      `INSERT INTO app.built_in_template_off VALUES ('${ws.own}', '${id}');`,
      "DELETE FROM app.built_in_template_off;",
    ]) {
      expect(acting("owner", statement)).toContain("permission denied");
    }
    await switchTo(template, false);
    const count = `SELECT count(*) FROM app.built_in_template_off;`;
    expect(acting("friend", count)).toBe("1");
    for (const who of ["guest", "outsider", "instance"] as const) {
      expect(acting(who, count), who).toBe("0");
    }
  });
});
