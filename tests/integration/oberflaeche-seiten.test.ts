import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  callAction,
  callWithValues,
  formOf,
  type Entered,
  type Fields,
} from "./forms";
import { baseUrl, compose, psql, psqlSession } from "./stack";
import { visible } from "./visible";

// The page tree of teamspaces and projects, used the way a browser without JavaScript uses it, and
// the calls the tree and the buttons for a new page make. Everything belongs to this run and is
// removed with SQL.
const run = randomBytes(4).toString("hex");
const names = [
  "editor", // edits the teamspace and both projects
  "reader", // reads the teamspace and the first project
  "plain", // member of the workspace without a role in any place
  "outsider", // admin of another workspace
] as const;
type Name = (typeof names)[number];
const ids = Object.fromEntries(names.map((n) => [n, randomUUID()])) as Record<
  Name,
  string
>;
const cookies = {} as Record<Name, string>;
const ws = { own: randomUUID(), other: randomUUID() };
const teamspace = randomUUID();
const project = randomUUID();
const archived = randomUUID();
const label = { unused: randomUUID(), plan: randomUUID() };
const pages = {
  top: randomUUID(), // in the teamspace, with one subpage
  below: randomUUID(),
  inProject: randomUUID(),
  inArchived: randomUUID(),
};
/** Further top pages of the project, more than one part of a level. */
const MANY = 120;
const PART = 100;

const role = (key: string) =>
  `(SELECT id FROM app.role WHERE workspace_id IS NULL AND key = '${key}')`;
const teamspacePath = `/workspaces/${ws.own}/wissen/${teamspace}`;
const inTeamspace = (page: string) => `${teamspacePath}/seiten/${page}`;
const projectPath = (id = project) => `/workspaces/${ws.own}/projekte/${id}`;
const inProject = (page: string, id = project) =>
  `${projectPath(id)}/dokumentation/${page}`;

const get = (path: string, who: Name) =>
  fetch(new URL(path, baseUrl), {
    // No keep-alive, see oberflaeche-konten.test.ts.
    headers: { Cookie: cookies[who], Connection: "close" },
    redirect: "manual",
  });
async function html(path: string, who: Name = "editor"): Promise<string> {
  const response = await get(path, who);
  expect(response.status, `${who} ${path}`).toBe(200);
  return (await response.text()).replaceAll("<!-- -->", "");
}
/** The main part, without the sidebar and without what is only data for scripts. */
const main = (source: string) =>
  source
    .match(/<main[\s\S]*<\/main>/)![0]
    .replace(/<script[\s\S]*?<\/script>/g, "");
const links = (source: string) =>
  [...source.matchAll(/href="([^"]*)"/g)].map(([, href]) => href);

/** What a button for a new page calls. */
async function create(
  place: { kind: "teamspace" | "project"; id: string },
  parentId: string | null = null,
  who: Name = "editor",
  workspaceId = ws.own,
) {
  const answer = await callWithValues(
    "createPageAction",
    "/hinweise",
    cookies[who],
    [{ workspaceId, place, parentId }],
  );
  return { answer, id: answer.match(/"pageId":"([^"]+)"/)?.[1] ?? "" };
}

beforeAll(() => {
  const secret = compose([
    "exec",
    "-T",
    "app",
    "printenv",
    "BETTER_AUTH_SECRET",
  ]).trim();
  const sessions = names.map((n) => {
    const token = randomBytes(24).toString("hex");
    const signature = createHmac("sha256", secret)
      .update(token)
      .digest("base64");
    cookies[n] =
      `qatlas-one.session_token=${encodeURIComponent(`${token}.${signature}`)}`;
    return `('${randomUUID()}', now() + interval '1 hour', '${token}', now(), '${ids[n]}')`;
  });
  const member = (place: string, kind: string, n: Name, key: string) =>
    `('${place}', '${ws.own}', '${kind}', '${ids[n]}', ${role(key)})`;
  const page = (
    id: string,
    place: string,
    parent: string | null,
    title: string,
  ) =>
    `('${id}'::uuid, '${place}'::uuid, ${parent ? `'${parent}'::uuid` : "NULL"}, 1, '${title} ${run}')`;
  const out = psqlSession(
    "postgres",
    `INSERT INTO app.auth_user (id, name, email, email_verified) VALUES
  ${names.map((n) => `('${ids[n]}', '${n}', '${n}-ui-seiten-${run}@qatlas-one.test', true)`).join(",")};
INSERT INTO app.auth_session (id, expires_at, token, updated_at, user_id) VALUES ${sessions.join(",")};
INSERT INTO app.workspace (id, name) VALUES ('${ws.own}', 'Seiten UI 1 ${run}'), ('${ws.other}', 'Seiten UI 2 ${run}');
INSERT INTO app.workspace_member (workspace_id, user_id, role_id) VALUES
  ('${ws.own}', '${ids.editor}', ${role("member")}), ('${ws.own}', '${ids.reader}', ${role("member")}),
  ('${ws.own}', '${ids.plain}', ${role("member")}), ('${ws.other}', '${ids.outsider}', ${role("admin")});
INSERT INTO app.teamspace (id, workspace_id, name) VALUES ('${teamspace}', '${ws.own}', 'Handbuch ${run}');
INSERT INTO app.project (id, workspace_id, name) VALUES
  ('${project}', '${ws.own}', 'Projekt ${run}'), ('${archived}', '${ws.own}', 'Alt ${run}');
INSERT INTO app.place_member (place_id, workspace_id, kind, user_id, role_id) VALUES
  ${[
    member(teamspace, "teamspace", "editor", "project_editor"),
    member(teamspace, "teamspace", "reader", "project_viewer"),
    member(project, "project", "editor", "project_editor"),
    member(project, "project", "reader", "project_viewer"),
    member(archived, "project", "editor", "project_editor"),
  ].join(",")};
INSERT INTO app.label (id, workspace_id, name, position, active, color) VALUES
  ('${label.unused}', '${ws.own}', 'Alt', 0.5, false, 'gray'), ('${label.plan}', '${ws.own}', 'Plan', 2, true, 'gray');
WITH added AS (
  INSERT INTO app.page (id, workspace_id, place_id, parent_id, position, title)
    SELECT v.id, '${ws.own}'::uuid, v.place, v.parent, v.position, v.title
      FROM (VALUES
        ${[
          page(pages.top, teamspace, null, "Oben"),
          page(pages.below, teamspace, pages.top, "Darunter"),
          page(pages.inProject, project, null, "Im Projekt"),
          page(pages.inArchived, archived, null, "Im Archiv"),
        ].join(",\n        ")}
      ) v (id, place, parent, position, title)
    UNION ALL
    SELECT gen_random_uuid(), '${ws.own}'::uuid, '${project}'::uuid, NULL::uuid, n + 1, 'Nummer ' || n
      FROM generate_series(1, ${MANY}) n
  RETURNING id, title),
labeled AS (
  INSERT INTO app.page_label (page_id, label_id, workspace_id)
    SELECT id, '${label.plan}', '${ws.own}' FROM added)
INSERT INTO app.page_version (page_id, workspace_id, number, title, label_ids, content)
  SELECT id, '${ws.own}', 1, title, ARRAY['${label.plan}'::uuid], '' FROM added;
UPDATE app.project SET archived_at = now() WHERE id = '${archived}';`,
  );
  expect(out).not.toContain("ERROR");
});

afterAll(() => {
  psqlSession(
    "postgres",
    `DELETE FROM app.job WHERE key IN (SELECT id::text FROM app.page WHERE workspace_id = '${ws.own}');
DELETE FROM app.workspace WHERE id IN ('${ws.own}', '${ws.other}');
DELETE FROM app.auth_user WHERE id IN (${names.map((n) => `'${ids[n]}'`).join(",")});`,
  );
});

describe("the page tree", () => {
  it("shows the top pages folded and leads to them", async () => {
    const shown = main(await html(teamspacePath));
    expect(links(shown)).toContain(inTeamspace(pages.top));
    expect(shown).toContain(`Unterseiten von Oben ${run}`);
    expect(shown).toContain('aria-expanded="false"');
    expect(shown).not.toContain(`Darunter ${run}`);
    // What the tree asks for when it is unfolded.
    const level = await get(
      `/api/v1/teamspaces/${teamspace}/pages?limit=${PART}&fields=id,title,version,hasChildren&parent=${pages.top}`,
      "editor",
    );
    expect(await level.json()).toEqual({
      data: [
        {
          id: pages.below,
          title: `Darunter ${run}`,
          version: 1,
          hasChildren: false,
        },
      ],
      nextCursor: null,
    });
  });

  it("shows the first part of a long level", async () => {
    const shown = main(await html(`${projectPath()}/dokumentation`));
    const listed = links(shown).filter((href) =>
      /\/dokumentation\/[0-9a-f-]{36}$/.test(href!),
    );
    expect(listed).toHaveLength(PART);
    expect(listed[0]).toBe(inProject(pages.inProject));
    expect(visible(shown)).toContain("Weitere Seiten laden");
  });

  it("shows the pages beside an open one of a project, not of a teamspace", async () => {
    const beside = /<aside aria-label="Seitenbaum"[\s\S]*?<\/aside>/;
    const shown = main(await html(inProject(pages.inProject), "reader"));
    const tree = shown.match(beside)![0];
    expect(links(tree)).toContain(inProject(pages.inProject));
    expect(tree).not.toContain("data-new-page");
    expect(main(await html(`${projectPath()}/dokumentation`))).not.toMatch(
      beside,
    );
    expect(main(await html(inTeamspace(pages.top)))).not.toMatch(beside);
  });

  it("shows a page with its way to the place, with its labels below the title", async () => {
    const shown = main(await html(inTeamspace(pages.below)));
    const way = shown.match(/<nav aria-label="Pfad"[\s\S]*?<\/nav>/)![0];
    expect(links(way)).toEqual([teamspacePath, inTeamspace(pages.top)]);
    expect(shown).toMatch(new RegExp(`<h1[^>]*>Darunter ${run}</h1>`));
    expect(shown).toContain('data-property="Etiketten"');
    expect(shown).toContain('data-tip="Etiketten ändern"');
    const read = main(await html(inTeamspace(pages.below), "reader"));
    expect(read).toContain("Seiten mit „Plan“ suchen");
    expect(read).not.toContain("Etiketten ändern");
    const other = main(await html(inProject(pages.inProject)));
    expect(links(other)).toContain(`${projectPath()}/dokumentation`);
  });
});

describe("the content of a page", () => {
  /** Stored as Markdown, the way a page without any change of its blocks keeps it. */
  const markdown = [
    "# Zweck",
    "",
    "<script>alert(1)</script>",
    "",
    "## Ablauf",
    "",
    "## Ablauf",
    "",
    "![Fremd](https://evil.example.org/a.png)",
  ].join("\n");
  const id = randomUUID();

  beforeAll(() => {
    // The version is added by one who only reads history, so that no date depends on the clock.
    const out = psqlSession(
      "postgres",
      `WITH added AS (
  INSERT INTO app.page (id, workspace_id, place_id, position, title, created_by)
  VALUES ('${id}', '${ws.own}', '${teamspace}', 9, 'Inhalt ${run}', '${ids.editor}')
  RETURNING id),
labeled AS (
  INSERT INTO app.page_label (page_id, label_id, workspace_id)
    SELECT id, '${label.plan}', '${ws.own}' FROM added)
INSERT INTO app.page_version (page_id, workspace_id, number, title, label_ids, content, created_by, created_at)
  SELECT id, '${ws.own}', 1, 'Inhalt ${run}', ARRAY['${label.plan}'::uuid], '${markdown}', '${ids.editor}', '2026-03-05 12:30Z'
    FROM added;`,
    );
    expect(out).not.toContain("ERROR");
  });

  it("shows it checked, with its headings to jump to", async () => {
    // Pinned on this device it comes with the page.
    const response = await fetch(new URL(inTeamspace(id), baseUrl), {
      headers: {
        Cookie: `${cookies.reader}; qatlas-one-outline-pinned=1`,
        Connection: "close",
      },
    });
    const shown = main(await response.text());
    const outline = shown.match(
      /<nav aria-label="Inhaltsverzeichnis"[\s\S]*?<\/nav>/,
    )![0];
    const targets = links(outline);
    expect(new Set(targets).size).toBe(3);
    for (const target of targets) {
      expect(shown).toContain(`id="${target!.slice(1)}"`);
    }
    expect(shown).toMatch(/<h3 id="block-[a-z0-9]{12}">Zweck<\/h3>/);
    expect(shown).toContain("&#x3C;script>alert(1)");
    expect(shown).not.toContain("<img");
  });

  it("allows only its own scripts and images", async () => {
    const response = await get(inTeamspace(id), "reader");
    const policy = response.headers.get("content-security-policy")!;
    expect(policy).toContain("img-src 'self' data: blob:");
    const nonce = policy.match(/'nonce-([^']+)'/)![1];
    const page = await response.text();
    for (const [tag] of page.matchAll(/<script[^>]*>/g)) {
      expect(tag).toContain(`nonce="${nonce}"`);
    }
  });

  it("names who changed it only to whoever may read the history", async () => {
    // It stands in the menu, which gets it as data of the whole document.
    const seen = await html(inTeamspace(id));
    expect(seen).toContain("zuletzt bearbeitet am 5. März 2026 um 13:30");
    const read = await html(inTeamspace(id), "reader");
    expect(read).toContain("Zuletzt bearbeitet am 5. März 2026");
    expect(read).not.toContain("5. März 2026 um 13:30");
  });

  it("says that a page is empty", async () => {
    expect(main(await html(inTeamspace(pages.top)))).toContain(
      "Diese Seite hat noch keinen Inhalt.",
    );
  });
});

describe("a new page", () => {
  const inHandbook = { kind: "teamspace" as const, id: teamspace };
  const inPlan = { kind: "project" as const, id: project };
  const stored = (id: string) =>
    psql(
      "postgres",
      `SELECT p.place_id || ' ' || coalesce(p.parent_id::text, '-') || ' ' || p.title
         FROM app.page p WHERE p.id = '${id}'`,
    );

  it("goes to the end of a teamspace, a project or below a page, without a title", async () => {
    const top = await create(inHandbook);
    expect(top.answer).toContain(`"href":"${inTeamspace(top.id)}"`);
    expect(stored(top.id)).toBe(`${teamspace} - Ohne Titel`);
    expect(main(await html(teamspacePath))).toContain("Ohne Titel");

    const below = await create(inHandbook, top.id);
    expect(stored(below.id)).toBe(`${teamspace} ${top.id} Ohne Titel`);
    const own = await create(inPlan);
    expect(own.answer).toContain(`"href":"${inProject(own.id)}"`);
    expect(stored(own.id)).toBe(`${project} - Ohne Titel`);

    // Under that name it is found.
    const found = await get("/api/v1/search?q=Ohne%20Titel", "editor");
    expect(await found.text()).toContain(own.id);
  });

  it("is refused with a reason", async () => {
    const count = () =>
      psql(
        "postgres",
        `SELECT count(*) FROM app.page WHERE workspace_id = '${ws.own}'`,
      );
    const before = count();
    const attempts: [Parameters<typeof create>, string][] = [
      // A page of another place, and a workspace the place does not belong to.
      [[inHandbook, pages.inProject], "gibt es hier nicht mehr."],
      [[inHandbook, null, "editor", ws.other], "Diesen Ort gibt es nicht mehr"],
      [[{ kind: "teamspace", id: project }], "Diesen Ort gibt es nicht mehr"],
      [[inHandbook, null, "reader"], "Dafür fehlt dir die Berechtigung."],
      [[inHandbook, null, "outsider"], "Diesen Ort gibt es nicht mehr"],
    ];
    for (const [asked, reason] of attempts) {
      expect((await create(...asked)).answer, reason).toContain(reason);
    }
    expect(count()).toBe(before);
  });

  it("is not created by opening the address of the former form", async () => {
    const count = () => psql("postgres", "SELECT count(*) FROM app.page");
    const before = count();
    const leadsTo = async (path: string, who: Name = "editor") => {
      const response = await get(path, who);
      expect(response.status, `${who} ${path}`).toBe(307);
      return new URL(response.headers.get("location")!, baseUrl).pathname;
    };
    expect(await leadsTo(inTeamspace("neu"))).toBe(teamspacePath);
    expect(await leadsTo(inTeamspace(`neu?unter=${pages.top}`))).toBe(
      inTeamspace(pages.top),
    );
    // Not a page of this place.
    expect(await leadsTo(inTeamspace(`neu?unter=${pages.inProject}`))).toBe(
      teamspacePath,
    );
    expect(await leadsTo(inProject("neu"), "reader")).toBe(
      `${projectPath()}/dokumentation`,
    );
    expect(count()).toBe(before);
  });
});

describe("the menu of a page", () => {
  const room = randomUUID(); // a teamspace, edited by the editor and read by the reader
  const goal = randomUUID(); // a project, edited by the editor and read by "plain"
  const looked = randomUUID(); // a project the editor only reads
  const a = randomUUID();
  const a1 = randomUUID();
  const b = randomUUID();
  const c = randomUUID();
  const roomPath = `/workspaces/${ws.own}/wissen/${room}`;
  let fields: Fields;

  beforeAll(async () => {
    const out = psqlSession(
      "postgres",
      `INSERT INTO app.teamspace (id, workspace_id, name) VALUES ('${room}', '${ws.own}', 'Raum ${run}');
INSERT INTO app.project (id, workspace_id, name) VALUES
  ('${goal}', '${ws.own}', 'Ziel ${run}'), ('${looked}', '${ws.own}', 'Lesen ${run}');
INSERT INTO app.place_member (place_id, workspace_id, kind, user_id, role_id) VALUES
  ('${room}', '${ws.own}', 'teamspace', '${ids.editor}', ${role("project_editor")}),
  ('${room}', '${ws.own}', 'teamspace', '${ids.reader}', ${role("project_viewer")}),
  ('${goal}', '${ws.own}', 'project', '${ids.editor}', ${role("project_editor")}),
  ('${goal}', '${ws.own}', 'project', '${ids.plain}', ${role("project_viewer")}),
  ('${looked}', '${ws.own}', 'project', '${ids.editor}', ${role("project_viewer")});
WITH added AS (
  INSERT INTO app.page (id, workspace_id, place_id, parent_id, position, title)
  VALUES ('${a}', '${ws.own}', '${room}', NULL, 1, 'A'),
         ('${a1}', '${ws.own}', '${room}', '${a}', 1, 'A1'),
         ('${b}', '${ws.own}', '${room}', NULL, 2, 'B'),
         ('${c}', '${ws.own}', '${room}', NULL, 3, 'C')
  RETURNING id, title),
labeled AS (
  INSERT INTO app.page_label (page_id, label_id, workspace_id)
    SELECT id, '${label.unused}', '${ws.own}' FROM added)
INSERT INTO app.page_version (page_id, workspace_id, number, title, label_ids, content)
  SELECT id, '${ws.own}', 1, title, ARRAY['${label.unused}'::uuid], '' FROM added;`,
    );
    expect(out).not.toContain("ERROR");
    fields = formOf(await html(roomPath), "data-page-commands");
  });

  const ask = (
    intent: string,
    pageId: string,
    entered: Entered = {},
    who: Name = "editor",
  ) =>
    callAction(roomPath, cookies[who], fields, {
      intent,
      pageId,
      version: "1",
      ...entered,
    });
  /** The pages of the teamspace with their version, each behind the one above it. */
  const tree = () =>
    psql(
      "postgres",
      `SELECT string_agg(coalesce(q.title, '') || '/' || p.title || p.version, ' ' ORDER BY q.title NULLS FIRST, p.position)
         FROM app.page p LEFT JOIN app.page q ON q.id = p.parent_id WHERE p.place_id = '${room}'`,
    );
  const DONE = '"status":"done"';

  it("knows the steps up and down in the view of a page", async () => {
    const steps = async (page: string) => {
      const read = (path: string) =>
        fetch(new URL(path, baseUrl), {
          headers: { Cookie: cookies.editor, Connection: "close", RSC: "1" },
          redirect: "manual",
        });
      let response = await read(`${roomPath}/seiten/${page}`);
      // Next first redirects a request without its cache key.
      if (response.status === 307) {
        response = await read(response.headers.get("location")!);
      }
      return (await response.text()).match(/"steps":(\{.*?\})/)?.[1];
    };
    expect(JSON.parse((await steps(b))!)).toEqual({
      up: null,
      previous: a,
      down: c,
    });
    expect(JSON.parse((await steps(c))!)).toEqual({ up: a, previous: b });
  });

  it("orders pages and puts them under others, but not where they do not fit", async () => {
    expect(await ask("move", c, { parentId: "", after: a })).toContain(DONE);
    expect(await ask("move", b, { parentId: "", after: "" })).toContain(DONE);
    expect(await ask("move", c, { parentId: a })).toContain(DONE);
    const now = "/B1 /A1 A/A11 A/C1";
    expect(tree()).toBe(now);

    const refused: [string, Entered, string][] = [
      [a, { parentId: c }, "nicht unter sich selbst"],
      [b, { parentId: pages.top }, "gibt es hier nicht mehr."],
      [b, { parentId: "", after: a1 }, "Die Reihenfolge hat sich"],
      [b, { parentId: a, version: "7" }, "inzwischen geändert"],
    ];
    for (const [page, entered, reason] of refused) {
      const answer = await ask("move", page, entered);
      expect(answer).not.toContain(DONE);
      expect(answer).toContain(reason);
    }
    expect(tree()).toBe(now);
  });

  it("changes the title on top of the version that was seen", async () => {
    expect(await ask("rename", b, { title: " Neu  B " })).toContain(DONE);

    const late = await ask("rename", b, { title: "Spät" });
    expect(late).toContain("Sie heißt jetzt „Neu B“");
    expect(late).toContain('"version":2');
    const again = { version: "2" };
    expect(await ask("rename", b, { title: " ", ...again })).toContain(
      "Der Titel fehlt",
    );
    expect(main(await html(`${roomPath}/seiten/${b}`))).toContain("Neu B</h1>");
  });

  it("gives a page exactly the chosen labels, unless somebody else set others", async () => {
    const { unused, plan } = label;
    const set = (labels: string[], base: string[], who: Name = "editor") =>
      callWithValues(
        "savePageLabelsAction",
        `${roomPath}/seiten/${b}`,
        cookies[who],
        [{ place: { kind: "teamspace", id: room }, pageId: b, labels, base }],
      );
    // One that is not in use any more can stay.
    expect(await set([unused, plan], [unused])).toContain('"status":"saved"');
    const late = await set([], [unused]);
    expect(late).toContain("Jemand hat inzwischen andere Etiketten gesetzt.");
    expect(late).toContain('"current"');
    expect(await set([plan], [unused, plan])).toContain('"status":"saved"');
    expect(await set([unused], [plan])).toContain("nicht mehr aktiv");
    expect(await set([], [plan], "reader")).toContain("nur noch lesen");
    expect(await set([], [plan], "outsider")).toContain("gibt es nicht mehr");
    expect(main(await html(`${roomPath}/seiten/${b}`))).toContain("Plan");
  });

  it("gives a page a value of a custom field, and shows it by the name of the option", async () => {
    const [field, open, done] = Array.from({ length: 3 }, () => randomUUID());
    const out = psqlSession(
      "postgres",
      `INSERT INTO app.field_definition (id, workspace_id, name, type) VALUES ('${field}', '${ws.own}', 'Reife ${run}', 'single_select');
INSERT INTO app.field_option (id, workspace_id, definition_id, name, color, position) VALUES
  ('${open}', '${ws.own}', '${field}', 'Entwurf ${run}', 'red', 1), ('${done}', '${ws.own}', '${field}', 'Gültig ${run}', 'green', 2);`,
    );
    expect(out).not.toContain("ERROR");
    const path = `${roomPath}/seiten/${b}`;
    const set = (value: string[], base: string[], who: Name = "editor") =>
      callWithValues("savePageFieldAction", path, cookies[who], [
        {
          place: { kind: "teamspace", id: room },
          pageId: b,
          fieldId: field,
          value,
          base,
        },
      ]);
    expect(main(await html(path))).not.toContain(`Reife ${run}`);
    expect(await set([open!], [])).toContain('"status":"saved"');
    const late = await set([done!], []);
    expect(late).toContain(`„Reife ${run}“ inzwischen geändert`);
    expect(await set([done!], [open!], "reader")).toContain("nur noch lesen");
    expect(await set([], [open!], "outsider")).toContain("gibt es nicht mehr");
    for (const who of ["editor", "reader"] as const) {
      const shown = main(await html(path, who));
      expect(shown, who).toContain('id="customFields"');
      expect(shown, who).toContain(`Reife ${run}`);
      expect(shown, who).toContain(`Entwurf ${run}`);
    }
    expect(await set([], [open!])).toContain('"status":"saved"');
    expect(main(await html(path, "reader"))).not.toContain(`Reife ${run}`);
  });

  it("refuses readers, others and ids that do not belong together", async () => {
    const before = tree();
    const forbidden = "Dafür fehlt dir die Berechtigung.";
    const noPlace = "Diesen Ort gibt es nicht mehr";
    const noPage = "Diese Seite gibt es hier nicht mehr.";
    const attempts: [string, string, Entered, string, Name?][] = [
      ["rename", a, { title: "X" }, forbidden, "reader"],
      ["move", a1, { parentId: "" }, forbidden, "reader"],
      ["rename", a, { title: "X" }, noPlace, "plain"],
      ["move", a1, { parentId: "" }, noPlace, "outsider"],
      ["places", a, {}, noPlace, "outsider"],
      ["rename", pages.top, { title: "X" }, noPage],
      ["move", "keine-id", { parentId: "" }, noPage],
      ["rename", a, { title: "X", workspaceId: ws.other }, noPlace],
      ["rename", a, { title: "X", teamspaceId: project }, noPlace],
      ["rename", a, { title: "X", teamspaceId: teamspace }, noPage],
    ];
    for (const [intent, page, entered, reason, who] of attempts) {
      const answer = await ask(intent, page, entered, who);
      expect(answer, `${intent} ${who}`).toContain(reason);
      expect(answer).not.toContain(DONE);
    }
    expect(tree()).toBe(before);
  });

  it("drops into another place at once for the same readers, and takes it back", async () => {
    const before = tree();
    const below = () =>
      psql(
        "postgres",
        `SELECT string_agg(title, ' ' ORDER BY position) FROM app.page WHERE parent_id = '${pages.top}'`,
      );
    const there = below();
    // Somebody new would see it: nothing happens before that was confirmed.
    const asking = await ask("drop", c, { targetId: goal, parentId: "" });
    expect(asking).toContain('"status":"preview"');
    const to = { targetId: teamspace, parentId: pages.top, after: "" };
    const refusals: [Entered, string, Name?][] = [
      [{ ...to, targetId: looked }, "Dorthin lässt sich"],
      [{ ...to, targetId: archived }, "Dorthin lässt sich"],
      [{ ...to, parentId: b }, "gibt es hier nicht mehr."],
      [{ ...to, after: a1 }, "Die Reihenfolge hat sich"],
      [to, "Dorthin lässt sich", "reader"],
      [to, "Diesen Ort gibt es nicht mehr", "plain"],
      [to, "Diesen Ort gibt es nicht mehr", "outsider"],
    ];
    for (const [entered, reason, who] of refusals) {
      const answer = await ask("drop", c, entered, who);
      expect(answer).toContain(reason);
      expect(answer).not.toContain(DONE);
    }
    expect(tree()).toBe(before);

    const moved = await ask("drop", c, to);
    expect(moved).toContain(DONE);
    expect(moved).toContain(`"from":{"parentId":"${a}","after":"${a1}"`);
    expect(below()).toBe(`C ${there}`);

    const back = (entered: Entered, who?: Name) =>
      ask(
        "back",
        c,
        {
          teamspaceId: teamspace,
          movedTo: pages.top,
          targetId: room,
          parentId: a,
          after: a1,
          ...entered,
        },
        who,
      );
    expect(await back({ movedTo: "" })).toContain("weiter verschoben");
    expect(await back({}, "reader")).toContain("bleibt, wo sie ist");
    expect(await back({}, "outsider")).toContain("Diesen Ort gibt es nicht");
    expect(below()).toBe(`C ${there}`);
    expect(await back({})).toContain("wieder an der alten Stelle");
    expect(tree()).toBe(before);
    expect(below()).toBe(there);

    // The page it stood behind is somewhere else by now.
    expect(await ask("drop", c, to)).toContain(DONE);
    expect(await back({ after: b })).toContain("nicht genau an der alten");
    expect(tree()).toBe(before);
  });

  it("takes the files of a page along, and back only those it took into their folder", async () => {
    const folder = randomUUID();
    const files = {
      along: randomUUID(), // in the teamspace of the page, goes along
      there: randomUUID(), // lies at the target already, and only this page shows it
      used: randomUUID(), // lies there too, and another page shows it
    };
    const add = (id: string, place: string) => `
INSERT INTO app.file (id, workspace_id, teamspace_id, name) VALUES ('${id}', '${ws.own}', '${place}', 'x');
INSERT INTO app.file_version (file_id, workspace_id, number, name, content_type, size, sha256, storage_key)
  VALUES ('${id}', '${ws.own}', 1, 'x', 'text/plain', 0, repeat('0', 64), 'aa/bb/aabb${randomBytes(14).toString("hex")}');`;
    const contentOf = (page: string, ...shown: string[]) =>
      `UPDATE app.page_version SET content = '${shown.map((id) => `::file[x]{file="${id}"}`).join("\n\n")}' WHERE page_id = '${page}' AND number = 1;`;
    const out = psqlSession(
      "postgres",
      `BEGIN;${add(files.along, room)}${add(files.there, teamspace)}${add(files.used, teamspace)}
INSERT INTO app.file_folder (id, workspace_id, place_id, name) VALUES ('${folder}', '${ws.own}', '${room}', 'Pläne');
UPDATE app.file SET folder_id = '${folder}' WHERE id = '${files.along}';
${contentOf(c, ...Object.values(files))}${contentOf(pages.below, files.used)}
COMMIT;`,
    );
    expect(out).not.toContain("ERROR");
    const places = () =>
      Object.values(files).map((id) =>
        psql(
          "postgres",
          `SELECT teamspace_id FROM app.file WHERE id = '${id}'`,
        ),
      );
    const folderOf = () =>
      psql(
        "postgres",
        `SELECT folder_id FROM app.file WHERE id = '${files.along}'`,
      );
    const before = places();
    const moved = await ask("drop", c, { targetId: teamspace, parentId: "" });
    expect(moved).toContain(DONE);
    expect(moved).toContain(`"files":["${files.along}:${folder}"]`);
    expect(folderOf()).toBe("");
    expect(places()).toEqual([teamspace, teamspace, teamspace]);

    const back = (names: string[]) =>
      ask("back", c, {
        teamspaceId: teamspace,
        movedTo: "",
        targetId: room,
        parentId: a,
        after: a1,
        files: names.join(","),
      });
    expect(await back([`${files.along}:${folder}`])).toContain(DONE);
    expect(places()).toEqual(before);
    expect(folderOf()).toBe(folder);

    // What the client names is checked like any other move.
    expect(
      await ask("drop", c, { targetId: teamspace, parentId: "" }),
    ).toContain(DONE);
    expect(
      await back([
        "x",
        `${files.along}:${randomUUID()}`,
        `${files.used}:${folder}`,
        randomUUID(),
      ]),
    ).toContain(DONE);
    expect(places()).toEqual(before);
    expect(folderOf()).toBe("");

    // One that stays behind has to be confirmed, also when the same people see the page there.
    psql(
      "postgres",
      `${contentOf(c, files.along)} ${contentOf(a, files.along)}`,
    );
    const asked = await ask("drop", c, { targetId: teamspace, parentId: "" });
    expect(asked).toContain('"status":"preview"');
    expect(asked).toContain(`"left":[{"id":"${files.along}"`);
    expect(places()).toEqual(before);
    psql(
      "postgres",
      `${contentOf(c)} ${contentOf(a)} ${contentOf(pages.below)}`,
    );
  });

  it("moves to another place after the shown preview was confirmed", async () => {
    const places = await ask("places", a);
    const offered = JSON.parse(places.match(/"places":(\[.*?\])/)![1]!) as {
      id: string;
    }[];
    // Neither its own place, nor one that is archived or that the editor only reads.
    expect(offered.map(({ id }) => id).sort()).toEqual(
      [goal, project, teamspace].sort(),
    );
    for (const targetId of [looked, archived, ws.other]) {
      expect(await ask("preview", a, { targetId })).toContain(
        "Dorthin lässt sich die Seite nicht mehr verschieben.",
      );
    }

    // A with the two pages below it. Only "plain" sees the goal and not the teamspace.
    const shown = await ask("preview", a, { targetId: goal });
    expect(shown).toContain('"pages":3');
    expect(shown).toMatch(
      new RegExp(`"newReaders":\\[\\{"id":"${ids.plain}"[^\\]]*\\}\\]`),
    );
    const seen = JSON.parse(
      shown.match(/"seen":("(?:[^"\\]|\\.)*")/)![1]!,
    ) as string;
    const relocate = (entered: Entered) =>
      ask("relocate", a, { targetId: goal, seen, ...entered });
    expect(await relocate({ seen: "[]" })).toContain("Seit der Vorschau");
    expect(await relocate({ version: "9" })).toContain("inzwischen geändert");
    expect(await relocate({ targetId: looked })).toContain("Dorthin");
    expect((await get(`${roomPath}/seiten/${a}`, "editor")).status).toBe(200);

    // The open page is one below, and moves along.
    const moved = await relocate({ openPageId: a1 });
    expect(moved).toContain(DONE);
    expect(moved).toContain(`"href":"${inProject(a1, goal)}"`);
    expect((await get(`${roomPath}/seiten/${a}`, "editor")).status).toBe(404);
    const there = main(await html(inProject(a1, goal), "plain"));
    expect(links(there)).toContain(inProject(a, goal));
  });
});

describe("access", () => {
  // Beside the title of a page a reader keeps the menu, for the export.
  it("offers a reader the pages without changes", async () => {
    for (const path of [
      teamspacePath,
      inTeamspace(pages.top),
      `${projectPath()}/dokumentation`,
      inProject(pages.inProject),
    ]) {
      const own = await html(path);
      expect(own, path).toContain("data-new-page");
      expect(main(own), path).toContain('aria-label="Aktionen für ');
      const seen = await html(path, "reader");
      expect(seen, path).toContain(
        `${path.includes("wissen") ? "Oben" : "Im Projekt"} ${run}`,
      );
      expect(seen).not.toContain("data-new-page");
      expect(main(seen)).not.toContain("anlegen");
      expect(seen).not.toContain("data-page-commands");
      if (!path.includes("/seiten/") && !path.includes("/dokumentation/")) {
        expect(visible(seen)).not.toContain("Aktionen für");
      }
    }
  });

  it("offers nobody changes in an archived place", async () => {
    const seen = await html(inProject(pages.inArchived, archived));
    expect(seen).toContain(`Im Archiv ${run}`);
    expect(main(seen)).not.toContain("anlegen");
    expect(main(seen)).not.toContain("data-page-commands");
    expect(main(seen)).not.toContain("data-new-page");
  });

  it("answers 404 without access and under the address of another place", async () => {
    const own = [
      teamspacePath,
      inTeamspace(pages.top),
      inTeamspace("neu"),
      inProject(pages.inProject),
      inProject("neu"),
    ];
    for (const who of ["plain", "outsider"] as const) {
      for (const path of own) {
        const response = await get(path, who);
        expect(response.status, `${who} ${path}`).toBe(404);
        expect(await response.text()).not.toMatch(
          new RegExp(`(Handbuch|Projekt|Oben) ${run}`),
        );
      }
    }
    for (const path of [
      inTeamspace(pages.inProject),
      inTeamspace(randomUUID()),
      inTeamspace("keine-id"),
      inProject(pages.top),
      inProject(pages.inProject, archived),
      // A teamspace is no project, and neither lies in the other workspace.
      inProject(pages.top, teamspace),
      inTeamspace(pages.top).replace(ws.own, ws.other),
      inProject(pages.inProject).replace(ws.own, ws.other),
    ]) {
      expect((await get(path, "editor")).status, path).toBe(404);
    }
  });
});
