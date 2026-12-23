import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { formOf, postForm, type Entered } from "./forms";
import { baseUrl, compose, psql, psqlSession } from "./stack";

// The page tree of teamspaces and projects and the form for a new page, used the way a browser
// without JavaScript uses them, and the calls the tree makes. Everything belongs to this run and is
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
const type = { unused: randomUUID(), plan: randomUUID() };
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

async function create(path: string, entered: Entered, who: Name = "editor") {
  const fields = formOf(await html(path), 'name="title"');
  const response = await postForm(path, cookies[who], fields, entered);
  return {
    status: response.status,
    location: response.headers.get("location") ?? "",
    html: (await response.text()).replaceAll("<!-- -->", ""),
  };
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
      `buketz.session_token=${encodeURIComponent(`${token}.${signature}`)}`;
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
  ${names.map((n) => `('${ids[n]}', '${n}', '${n}-ui-seiten-${run}@buketz.test', true)`).join(",")};
INSERT INTO app.auth_session (id, expires_at, token, updated_at, user_id) VALUES ${sessions.join(",")};
INSERT INTO app.workspace (id, name) VALUES ('${ws.own}', 'Seiten UI 1 ${run}'), ('${ws.other}', 'Seiten UI 2 ${run}');
INSERT INTO app.workspace_member (workspace_id, user_id, role_id) VALUES
  ('${ws.own}', '${ids.editor}', ${role("member")}), ('${ws.own}', '${ids.reader}', ${role("member")}),
  ('${ws.own}', '${ids.plain}', ${role("member")}), ('${ws.other}', '${ids.outsider}', ${role("admin")});
INSERT INTO app.teamspace (id, workspace_id, name) VALUES ('${teamspace}', '${ws.own}', 'Handbuch ${run}');
INSERT INTO app.project (id, workspace_id, name, archived_at) VALUES
  ('${project}', '${ws.own}', 'Projekt ${run}', NULL), ('${archived}', '${ws.own}', 'Alt ${run}', now());
INSERT INTO app.place_member (place_id, workspace_id, kind, user_id, role_id) VALUES
  ${[
    member(teamspace, "teamspace", "editor", "project_editor"),
    member(teamspace, "teamspace", "reader", "project_viewer"),
    member(project, "project", "editor", "project_editor"),
    member(project, "project", "reader", "project_viewer"),
    member(archived, "project", "editor", "project_editor"),
  ].join(",")};
INSERT INTO app.page_type (id, workspace_id, name, position, active) VALUES
  ('${type.unused}', '${ws.own}', 'Alt', 0.5, false), ('${type.plan}', '${ws.own}', 'Plan', 2, true);
WITH added AS (
  INSERT INTO app.page (id, workspace_id, place_id, parent_id, position, title, type_id)
    SELECT v.id, '${ws.own}'::uuid, v.place, v.parent, v.position, v.title, '${type.plan}'::uuid
      FROM (VALUES
        ${[
          page(pages.top, teamspace, null, "Oben"),
          page(pages.below, teamspace, pages.top, "Darunter"),
          page(pages.inProject, project, null, "Im Projekt"),
          page(pages.inArchived, archived, null, "Im Archiv"),
        ].join(",\n        ")}
      ) v (id, place, parent, position, title)
    UNION ALL
    SELECT gen_random_uuid(), '${ws.own}'::uuid, '${project}'::uuid, NULL::uuid, n + 1, 'Nummer ' || n, '${type.plan}'::uuid
      FROM generate_series(1, ${MANY}) n
  RETURNING id, title)
INSERT INTO app.page_version (page_id, workspace_id, number, title, type_id, content)
  SELECT id, '${ws.own}', 1, title, '${type.plan}', '' FROM added;`,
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
      `/api/v1/teamspaces/${teamspace}/pages?limit=${PART}&fields=id,title,hasChildren&parent=${pages.top}`,
      "editor",
    );
    expect(await level.json()).toEqual({
      data: [{ id: pages.below, title: `Darunter ${run}`, hasChildren: false }],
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
    expect(shown).toContain("Weitere Seiten laden");
  });

  it("shows a page with its way to the place and its type", async () => {
    const shown = main(await html(inTeamspace(pages.below)));
    const way = shown.match(/<nav aria-label="Pfad"[\s\S]*?<\/nav>/)![0];
    expect(links(way)).toEqual([teamspacePath, inTeamspace(pages.top)]);
    expect(shown).toMatch(new RegExp(`<h2[^>]*>Darunter ${run}</h2>`));
    expect(shown).toContain("Typ: Plan");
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
    "![Fremd](https://evil.example.org/a.png)",
  ].join("\n");
  const id = randomUUID();

  beforeAll(() => {
    // The version is added by one who only reads history, so that no date depends on the clock.
    const out = psqlSession(
      "postgres",
      `WITH added AS (
  INSERT INTO app.page (id, workspace_id, place_id, position, title, type_id, created_by)
  VALUES ('${id}', '${ws.own}', '${teamspace}', 9, 'Inhalt ${run}', '${type.plan}', '${ids.editor}')
  RETURNING id)
INSERT INTO app.page_version (page_id, workspace_id, number, title, type_id, content, created_by, created_at)
  SELECT id, '${ws.own}', 1, 'Inhalt ${run}', '${type.plan}', '${markdown}', '${ids.editor}', '2026-03-05 12:30Z'
    FROM added;`,
    );
    expect(out).not.toContain("ERROR");
  });

  it("shows it checked, with its headings to jump to", async () => {
    const shown = main(await html(inTeamspace(id), "reader"));
    const outline = shown.match(
      /<nav aria-label="Gliederung"[\s\S]*?<\/nav>/,
    )![0];
    const targets = links(outline);
    expect(targets).toHaveLength(2);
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
    const seen = main(await html(inTeamspace(id)));
    expect(seen).toContain(
      "editor, zuletzt bearbeitet am 5. März 2026 um 13:30",
    );
    const read = main(await html(inTeamspace(id), "reader"));
    expect(read).toContain("Zuletzt bearbeitet am 5. März 2026</p>");
    expect(read).not.toContain("13:30");
  });

  it("says that a page is empty", async () => {
    expect(main(await html(inTeamspace(pages.top)))).toContain(
      "Diese Seite hat noch keinen Inhalt.",
    );
  });
});

describe("a new page", () => {
  const stored = (id: string) =>
    psql(
      "postgres",
      `SELECT p.place_id || ' ' || coalesce(p.parent_id::text, '-') || ' ' || p.title || ' ' || t.name
         FROM app.page p JOIN app.page_type t ON t.id = p.type_id WHERE p.id = '${id}'`,
    );

  it("goes to the end of a teamspace, a project or below a page", async () => {
    // Without a choice the type is the first active one, "Notiz".
    const top = await create(inTeamspace("neu"), { title: " Eins  zwei " });
    expect(top.status).toBe(303);
    const id = top.location.split("/").at(-1)!;
    expect(new URL(top.location, baseUrl).pathname).toBe(inTeamspace(id));
    expect(stored(id)).toBe(`${teamspace} - Eins zwei Notiz`);
    expect(main(await html(teamspacePath))).toContain("Eins zwei");

    const below = await create(inTeamspace(`neu?unter=${id}`), {
      title: "Drei",
      type: type.plan,
    });
    expect(stored(below.location.split("/").at(-1)!)).toBe(
      `${teamspace} ${id} Drei Plan`,
    );
    const own = await create(inProject("neu"), { title: "Vier" });
    const ownId = own.location.split("/").at(-1)!;
    expect(new URL(own.location, baseUrl).pathname).toBe(inProject(ownId));
    expect(stored(ownId)).toBe(`${project} - Vier Notiz`);
  });

  it("is refused with a reason, and keeps what was entered", async () => {
    const count = () =>
      psql(
        "postgres",
        `SELECT count(*) FROM app.page WHERE workspace_id = '${ws.own}'`,
      );
    const before = count();
    const path = inTeamspace("neu");
    const nameless = await create(path, { title: "  ", type: type.plan });
    expect(nameless.html).toContain("Der Titel fehlt");
    expect(nameless.html).toMatch(
      new RegExp(`<option value="${type.plan}" selected`),
    );
    const attempts: [Entered, string, Name?][] = [
      [{ type: type.unused }, "Diesen Seitentyp gibt es hier nicht mehr."],
      // A page of another place, and a workspace the place does not belong to.
      [{ parentId: pages.inProject }, "gibt es hier nicht mehr."],
      [{ workspaceId: ws.other }, "Diesen Ort gibt es nicht mehr"],
      [{ teamspaceId: project }, "Diesen Ort gibt es nicht mehr"],
      [{}, "Dafür fehlt dir die Berechtigung.", "reader"],
    ];
    for (const [entered, reason, who] of attempts) {
      const answer = await create(path, { title: "Bleibt", ...entered }, who);
      expect(answer.location, reason).toBe("");
      // A reader does not get the form again.
      if (!who) {
        expect(answer.html).toContain(reason);
        expect(answer.html).toContain('value="Bleibt"');
      }
    }
    await create(path, { title: "Fremd" }, "outsider");
    expect(count()).toBe(before);
  });
});

describe("access", () => {
  it("offers a reader the pages without actions", async () => {
    for (const path of [
      teamspacePath,
      inTeamspace(pages.top),
      `${projectPath()}/dokumentation`,
      inProject(pages.inProject),
    ]) {
      expect(await html(path), path).toContain(`/neu`);
      const seen = await html(path, "reader");
      expect(seen, path).toContain(
        `${path.includes("wissen") ? "Oben" : "Im Projekt"} ${run}`,
      );
      expect(links(seen).filter((href) => href!.includes("/neu"))).toEqual([]);
      expect(main(seen)).not.toContain("anlegen");
    }
    for (const path of [inTeamspace("neu"), inProject("neu")]) {
      expect((await get(path, "reader")).status, path).toBe(404);
    }
  });

  it("offers nobody actions in an archived place", async () => {
    const seen = await html(inProject(pages.inArchived, archived));
    expect(seen).toContain(`Im Archiv ${run}`);
    expect(main(seen)).not.toContain("anlegen");
    expect((await get(inProject("neu", archived), "editor")).status).toBe(404);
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
      inTeamspace(`neu?unter=${pages.inProject}`),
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
