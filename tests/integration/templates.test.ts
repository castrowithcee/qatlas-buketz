import { randomUUID } from "node:crypto";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
} from "vitest";
import { createApiTokenValue } from "@/lib/tokens/token";
import {
  acting,
  admin,
  call,
  ids,
  newPage,
  ok,
  role,
  setRole,
  setUp,
  sql,
  status,
  team,
  tearDown,
  ws,
  type Doc,
  type Name,
} from "./persoenlicher-bereich-daten";
import {
  baseUrl,
  databaseSession,
  filesScanned,
  isWaiting,
  waitFor,
} from "./stack";
import { withoutBuiltInTemplates } from "./without-built-in-templates";

// Templates over HTTP: what is taken along and what stays out, whom a template tells what, who saves, changes and uses
// one, and that each of it happens as a whole or not at all. The member manages the places of the team, the colleague
// edits them, the friend is in the workspace and in no place. Everything is removed with SQL.

/** Seen by the member and the colleague, but not by the friend. */
const inner = randomUUID();
/** Seen by the colleague alone. */
const secret = randomUUID();
const page = { inner: randomUUID(), secret: randomUUID() };
const TITLE = {
  inner: "Klausurnotizen Zander",
  secret: "Verborgenes Blatt Quitte",
};
const label = { active: randomUUID(), retired: randomUUID() };
const field = {
  text: randomUUID(),
  number: randomUUID(),
  date: randomUUID(),
  person: randomUUID(),
};
const DATE = "2031-07-19";
const TEMPLATES = `/workspaces/${ws.own}/templates`;
const ORIGIN = new URL(baseUrl).origin;

type Template = Doc & {
  name: string;
  parts: number;
  files: number;
  mayChange: boolean;
  mayReplace: boolean;
};
type Outline = { id: string; parentId: string | null; title: string };
type Made = { kind: string; id: string; pages: number; files: number };
type Who = Name | { token: string };
type PageDoc = Doc & {
  title: string;
  labels: string[];
  customFields: Record<string, unknown>;
};

const refused = async (answer: Promise<Response>, expected: number) => {
  const response = await answer;
  const text = await response.text();
  expect(response.status, text).toBe(expected);
  return text;
};
const save = (body: object, who: Who = "member") =>
  call(who, "POST", TEMPLATES, body);
const saved = (body: object, who: Who = "member") =>
  ok<Template>(save({ name: "Vorlage", ...body }, who), 201);
const apply = (template: string, body: object, who: Who = "member") =>
  call(who, "POST", `/templates/${template}/use`, body);
const applied = (template: string, body: object, who: Who = "member") =>
  ok<Made>(apply(template, body, who), 201);
const remove = (template: string, version: number, who: Who = "member") =>
  call(who, "DELETE", `/templates/${template}`, undefined, {
    "If-Match": String(version),
  });
const list = async (who: Who, query = "") =>
  (
    await ok<{ data: Template[]; nextCursor: string | null }>(
      call(who, "GET", `${TEMPLATES}${query}`),
    )
  ).data;
const outline = async (template: string, who: Who = "member") =>
  (await ok<{ outline: Outline[] }>(call(who, "GET", `/templates/${template}`)))
    .outline;
const shown = async (
  template: string,
  part: string,
  who: Who,
  format = "markdown",
) => {
  const response = await call(
    who,
    "GET",
    `/templates/${template}/parts/${part}/content?format=${format}`,
  );
  const text = await response.text();
  expect(response.status, text).toBe(200);
  return text;
};

const newBelow = async (title: string, parentId?: string, more: object = {}) =>
  (
    await ok(
      call("member", "POST", `/teamspaces/${team.teamspace}/pages`, {
        ...newPage(title),
        ...(parentId && { parentId }),
        ...more,
      }),
      201,
    )
  ).id;
/** Replaces the content, by default by the colleague, who sees everything that a text here refers to. */
async function write(id: string, content: string, who: Who = "colleague") {
  const now = await call(who, "GET", `/pages/${id}/content`);
  await now.body?.cancel();
  const revision = Number(/\d+/.exec(now.headers.get("etag")!)![0]);
  const put = (more: object = {}) =>
    call(who, "PUT", `/pages/${id}/content`, { content, revision, ...more });
  let answer = await put();
  // What was there before may go.
  if (answer.status === 409) {
    const { error } = (await answer.json()) as { error: { losses: object[] } };
    answer = await put({ allow_loss: error.losses });
  }
  await ok(Promise.resolve(answer));
}
const contentOf = async (id: string, who: Who = "member", format = "json") => {
  const response = await call(
    who,
    "GET",
    `/pages/${id}/content?format=${format}`,
  );
  const text = await response.text();
  expect(response.status, text).toBe(200);
  return text;
};
const pageOf = (id: string, who: Who = "member") =>
  ok<PageDoc>(
    call(who, "GET", `/pages/${id}?fields=id,title,labels,customFields`),
  );
const below = (id: string) =>
  sql(`SELECT id FROM app.page WHERE parent_id = '${id}' ORDER BY position`)
    .split("\n")
    .filter(Boolean);
async function upload(name: string, content: string): Promise<string> {
  const { id } = await ok(
    call(
      "member",
      "POST",
      `/teamspaces/${team.teamspace}/files?name=${name}`,
      content,
    ),
    201,
  );
  await filesScanned(ws.own);
  return id;
}
const fileContent = async (id: string, who: Who = "member") => {
  const response = await call(who, "GET", `/files/${id}/content`);
  return response.ok ? response.text() : response.status;
};
const FILE_ID = /"file":"([0-9a-f-]{36})"/g;
const filesIn = (json: string) =>
  [...json.matchAll(FILE_ID)].map(([, id]) => id!);
const address = (id: string) =>
  `${ORIGIN}/workspaces/${ws.own}/wissen/${team.teamspace}/seiten/${id}`;

/** Everything that the database holds of a template. */
const stored = (template: string) =>
  sql(
    `SELECT t.name || t.description || string_agg(p.title || p.details::text || p.content::text, ' ' ORDER BY p.position)
       FROM app.template t JOIN app.template_part p ON p.template_id = t.id WHERE t.id = '${template}' GROUP BY t.id`,
  );
/** What a refusal must leave alone. */
const counts = () =>
  sql(
    `SELECT concat_ws(' ', ${[
      "template",
      "template_part",
      "page",
      "board",
      "file",
      "file_upload",
    ]
      .map(
        (table) =>
          `(SELECT count(*) FROM app.${table} WHERE workspace_id = '${ws.own}')`,
      )
      .join(", ")})`,
  );
const setLimit = (bytes: string) =>
  admin(
    `INSERT INTO app.workspace_storage_limit (workspace_id, max_bytes, version) VALUES ('${ws.own}', ${bytes}, 1)
  ON CONFLICT (workspace_id) DO UPDATE SET max_bytes = excluded.max_bytes, version = app.workspace_storage_limit.version + 1;`,
  );
const STORED_BYTES = `(SELECT COALESCE(sum(bytes), 0) FROM app.workspace_storage_change WHERE workspace_id = '${ws.own}')`;

/** A page with a subpage and one below that, which name each other, everything around them, a person and a date. */
async function original() {
  const image = await upload("Plan.png", "Inhalt des Plans");
  const root = await newBelow("Projektprotokoll", undefined, {
    labels: [label.active, label.retired],
    customFields: {
      [field.text]: "Büro",
      [field.number]: 2.5,
      [field.date]: DATE,
      [field.person]: ids.colleague,
    },
  });
  const child = await newBelow("Anhang", root);
  const leaf = await newBelow("Blatt", child);
  await write(
    root,
    `Von :mention[x]{account="${ids.colleague}"} zu :ref[x]{page="${child}"} und [hier](${address(leaf)}#abschnitt)

::image[Lageplan]{file="${image}"}

Siehe :ref[x]{page="${page.inner}"} sowie :ref[x]{page="${page.secret}"}`,
  );
  await write(
    child,
    `Zurück zu :ref[x]{page="${root}"}, weiter zu :ref[x]{page="${leaf}"}`,
  );
  await write(leaf, `Ganz zurück zu :ref[x]{page="${root}"}`);
  await ok(
    call("member", "PATCH", `/pages/${root}/symbol`, {
      ...{ version: 0, icon: "star" },
    }),
  );
  return { root, child, leaf, image };
}

let first: Awaited<ReturnType<typeof original>>;
let area = "";

beforeAll(async () => {
  setUp();
  withoutBuiltInTemplates();
  setRole("member", "project_manager", team.teamspace);
  setRole("member", "project_manager", team.project);
  admin(`INSERT INTO app.teamspace (id, workspace_id, name) VALUES
  ('${inner}', '${ws.own}', 'Klausur'), ('${secret}', '${ws.own}', 'Tresor');
INSERT INTO app.place_member (place_id, workspace_id, kind, user_id, role_id) VALUES
  ('${inner}', '${ws.own}', 'teamspace', '${ids.member}', ${role("project_viewer")}),
  ('${inner}', '${ws.own}', 'teamspace', '${ids.colleague}', ${role("project_editor")}),
  ('${secret}', '${ws.own}', 'teamspace', '${ids.colleague}', ${role("project_editor")});
INSERT INTO app.label (id, workspace_id, name, position, color) VALUES
  ('${label.active}', '${ws.own}', 'Bleibt', 101, 'red'), ('${label.retired}', '${ws.own}', 'Endet', 102, 'blue');
INSERT INTO app.field_definition (id, workspace_id, project_id, name, type) VALUES
  ${Object.entries(field)
    .map(
      ([type, id]) =>
        `('${id}', '${ws.own}', NULL, 'Vorlagenfeld ${type}', '${type}')`,
    )
    .join(",")};
BEGIN;
WITH added AS (
  INSERT INTO app.page (id, workspace_id, place_id, position, title) VALUES
    ('${page.inner}', '${ws.own}', '${inner}', 1, '${TITLE.inner}'), ('${page.secret}', '${ws.own}', '${secret}', 1, '${TITLE.secret}')
  RETURNING id, workspace_id, title)
INSERT INTO app.page_version (page_id, workspace_id, number, title, content)
  SELECT id, workspace_id, 1, title, '' FROM added;
COMMIT;`);
  area = (
    await ok(call("friend", "PUT", `/workspaces/${ws.own}/personal-area`))
  ).id;
  first = await original();
}, 180_000);
beforeEach(() => {
  // More requests than one account may send in the time the tests take.
  sql(
    `DELETE FROM app.rate_limit_counter WHERE split_part(key, ':', 2) IN
  (SELECT id::text FROM app.api_token WHERE user_id IN (${Object.values(ids)
    .map((id) => `'${id}'`)
    .join(",")}))`,
  );
});
afterEach(() => {
  setLimit("NULL");
  admin(`DELETE FROM app.template WHERE workspace_id = '${ws.own}';`);
});
afterAll(tearDown);

describe("a template of a page", () => {
  it("holds its subpages and images, but no person, no date and nothing that was hidden", async () => {
    const template = await saved({
      ...{ pageId: first.root, name: " Protokoll  Bau ", description: "Kurz" },
    });
    expect(template).toMatchObject({
      ...{ kind: "page", name: "Protokoll Bau", description: "Kurz" },
      ...{ parts: 3, files: 1, withSubpages: true, version: 1 },
      ...{ mayChange: true, mayReplace: true, createdBy: { id: ids.member } },
    });
    const held = stored(template.id);
    for (const gone of [
      ...[ids.colleague, DATE, TITLE.inner, TITLE.secret, page.secret],
      // What it was saved from, and where that is.
      ...[first.root, first.child, first.leaf, first.image, team.teamspace],
      ...[field.date, field.person, "mention"],
    ]) {
      expect(held, gone).not.toContain(gone);
    }
    // Outside only by the id.
    expect(held).toContain(page.inner);

    const [root, child, leaf] = await outline(template.id);
    expect([root, child, leaf]).toMatchObject([
      { title: "Projektprotokoll", parentId: null },
      { title: "Anhang", parentId: root!.id },
      { title: "Blatt", parentId: child!.id },
    ]);
  });

  it("makes everything anew, with references among the new pages", async () => {
    const { id: template } = await saved({ pageId: first.root });
    admin(
      `UPDATE app.label SET active = false WHERE id = '${label.retired}';
DELETE FROM app.notification WHERE account_id = '${ids.colleague}';`,
    );
    const made = await applied(template, {
      ...{ projectId: team.project, title: "Bauprotokoll" },
    });
    admin(`UPDATE app.label SET active = true WHERE id = '${label.retired}';`);
    expect(made).toEqual({
      ...{ kind: "page", id: expect.any(String), pages: 3, files: 1 },
    });
    const root = await pageOf(made.id);
    expect(root).toEqual({
      ...{ id: made.id, title: "Bauprotokoll", labels: [label.active] },
      customFields: { [field.text]: "Büro", [field.number]: 2.5 },
    });
    expect(
      await ok(call("member", "GET", `/pages/${made.id}/symbol`)),
    ).toMatchObject({ icon: "star" });

    const [child] = below(made.id);
    const [leaf] = below(child!);
    const text = await contentOf(made.id);
    expect(text).toContain(`"target":"${child}"`);
    expect(text).toContain(`/dokumentation/${leaf}#abschnitt`);
    expect(text).toContain(`"target":"${page.inner}"`);
    expect(await contentOf(child!)).toContain(`"target":"${made.id}"`);
    expect(await contentOf(child!)).toContain(`"target":"${leaf}"`);
    expect(await contentOf(leaf!)).toContain(`"target":"${made.id}"`);
    for (const gone of [
      ...["mention", ids.colleague, page.secret, TITLE.secret],
      ...[first.root, first.child, first.leaf, first.image],
    ]) {
      expect(text, gone).not.toContain(gone);
    }
    // The image is a file of its own in the new place.
    const [image] = filesIn(text);
    expect(await fileContent(image!)).toBe("Inhalt des Plans");
    expect(sql(`SELECT project_id FROM app.file WHERE id = '${image}'`)).toBe(
      team.project,
    );
    expect(
      sql(
        `SELECT count(*) FROM app.page_review WHERE page_id IN ('${made.id}', '${child}', '${leaf}')`,
      ),
    ).toBe("0");
    expect(
      sql(
        `SELECT count(*) FROM app.notification WHERE account_id = '${ids.colleague}'`,
      ),
    ).toBe("0");
  });

  it("takes the page alone when that is wanted", async () => {
    const template = await saved({ pageId: first.root, withSubpages: false });
    expect(template).toMatchObject({ parts: 1, withSubpages: false });
    const made = await applied(template.id, {
      ...{ teamspaceId: team.teamspace, parentId: first.leaf },
    });
    expect(below(first.leaf)).toEqual([made.id]);
    // What the page names among those below is outside of the template then.
    expect(await contentOf(made.id)).toContain(`"target":"${first.child}"`);
    admin(`DELETE FROM app.page WHERE id = '${made.id}';`);
  });

  it("stays what it is when the original is deleted for good", async () => {
    const its = await original();
    const template = await saved({ pageId: its.root });
    const before = stored(template.id);
    const [part] = await outline(template.id);
    admin(`DELETE FROM app.page WHERE id = '${its.leaf}';
DELETE FROM app.page WHERE id = '${its.child}';
DELETE FROM app.page WHERE id = '${its.root}';
DELETE FROM app.file WHERE id = '${its.image}';`);
    expect(stored(template.id)).toBe(before);
    expect(await shown(template.id, part!.id, "friend")).toContain("Lageplan");
    const made = await applied(template.id, { projectId: team.project });
    expect(made).toMatchObject({ pages: 3, files: 1 });
    const [image] = filesIn(await contentOf(made.id));
    expect(await fileContent(image!)).toBe("Inhalt des Plans");

    expect(await list("member")).toHaveLength(1);
    const [now] = await list("member", "?fields=mayChange,mayReplace");
    expect(now).toEqual({ mayChange: true, mayReplace: false });
    await refused(
      call("member", "POST", `/templates/${template.id}/replace`, {
        version: 1,
      }),
      409,
    );
    expect(stored(template.id)).toBe(before);
  });

  it("tells each reader only what that one may see", async () => {
    const { id } = await saved({ pageId: first.root });
    const [root, child] = await outline(id);
    for (const format of ["markdown", "html", "json"]) {
      const forFriend = await shown(id, root!.id, "friend", format);
      expect(forFriend, format).not.toContain(TITLE.inner);
      expect(forFriend, format).not.toContain(TITLE.secret);
      expect(forFriend, format).not.toContain(team.teamspace);
    }
    const html = await shown(id, root!.id, "member", "html");
    expect(html).toContain(TITLE.inner);
    expect(html).toContain("Anhang");
    expect(await shown(id, child!.id, "friend", "html")).toContain(
      "Projektprotokoll",
    );
    const [image] = filesIn(await shown(id, root!.id, "friend", "json"));
    expect(await fileContent(image!, "friend")).toBe("Inhalt des Plans");
    expect(await fileContent(image!, "guest")).toBe(404);
    // It is no file of a place, so nothing else can be done with it.
    expect(await status(call("member", "GET", `/files/${image}`))).toBe(404);
  });

  it("becomes a text where the new author does not see what it names", async () => {
    const { id } = await saved({ pageId: first.root });
    const made = await applied(id, { personalId: area }, "friend");
    const text = await contentOf(made.id, "friend");
    expect(text).not.toContain(page.inner);
    expect(text).not.toContain(TITLE.inner);
    expect(text).toContain("nicht übernommen");
    const [image] = filesIn(text);
    expect(await fileContent(image!, "friend")).toBe("Inhalt des Plans");
    expect(await fileContent(image!, "member")).toBe(404);
  });
});

describe("an empty page", () => {
  it("begins with the template and keeps its id and what it has", async () => {
    const { id: template } = await saved({ pageId: first.root });
    const empty = await newBelow("Wochenrunde", undefined, {
      customFields: { [field.text]: "Eigener Wert" },
    });
    const made = await applied(template, { pageId: empty });
    expect(made).toEqual({ kind: "page", id: empty, pages: 3, files: 1 });
    const its = await pageOf(empty);
    expect(its).toMatchObject({
      ...{ title: "Wochenrunde", labels: [label.active, label.retired] },
      customFields: { [field.text]: "Eigener Wert", [field.number]: 2.5 },
    });
    const [child] = below(empty);
    expect(await contentOf(empty)).toContain(`"target":"${child}"`);
    expect(await contentOf(child!)).toContain(`"target":"${empty}"`);

    // Now it has a content.
    const before = counts();
    await refused(apply(template, { pageId: empty }), 409);
    expect(counts()).toBe(before);
  });

  it("gets the title only while it has none", async () => {
    const { id: template } = await saved({ pageId: first.child });
    const untitled = await newBelow("Ohne Titel");
    const kept = await pageOf(untitled);
    await applied(template, { pageId: untitled });
    expect(kept.title).toBe("Ohne Titel");
    expect((await pageOf(untitled)).title).toBe("Anhang");
  });
});

describe("a template of a board", () => {
  it("holds its elements and images and makes a new one", async () => {
    const image = await upload("Skizze.png", "Inhalt der Skizze");
    const board = await ok(
      call("member", "POST", `/teamspaces/${team.teamspace}/boards`, {
        name: "Ablaufplan",
      }),
      201,
    );
    await ok(
      call("member", "POST", `/boards/${board.id}/elements`, {
        add: [
          { type: "rectangle", text: "Beginn", link: address(first.root) },
          { type: "image", file: image },
        ],
      }),
    );
    const template = await saved({ boardId: board.id });
    expect(template).toMatchObject({ kind: "board", parts: 1, files: 1 });
    expect(stored(template.id)).not.toContain(board.id);
    const [part] = await outline(template.id);
    const picture = await call(
      "friend",
      "GET",
      `/templates/${template.id}/parts/${part!.id}/svg`,
    );
    expect(await picture.text()).toContain("Beginn");

    admin(`DELETE FROM app.board WHERE id = '${board.id}';
DELETE FROM app.file WHERE id = '${image}';`);
    const made = await applied(template.id, { projectId: team.project });
    expect(made).toMatchObject({ kind: "board", pages: 0, files: 1 });
    const drawn = await (
      await call("member", "GET", `/boards/${made.id}/content`)
    ).text();
    expect(drawn).toContain("Beginn");
    const [copy] = filesIn(drawn.replace(/\s/g, ""));
    expect(copy).not.toBe(image);
    expect(await fileContent(copy!)).toBe("Inhalt der Skizze");
    // It goes neither below a page nor onto one.
    const empty = await newBelow("Leer");
    await refused(apply(template.id, { pageId: empty }), 400);
    await refused(
      apply(template.id, { teamspaceId: team.teamspace, parentId: empty }),
      400,
    );
  });
});

describe("saving anew", () => {
  it("takes the content of now with new files and leaves what was made of it", async () => {
    const its = await original();
    const template = await saved({ pageId: its.root });
    const made = await applied(template.id, { projectId: team.project });
    const before = await contentOf(made.id);
    const image = await upload("Neu.png", "Neuer Plan");
    await write(its.root, `Neuer Text\n\n::image[Neu]{file="${image}"}`);

    const replace = (version: number, who: Who = "member") =>
      call(who, "POST", `/templates/${template.id}/replace`, { version });
    await refused(replace(7), 409);
    expect(await refused(replace(1, "colleague"), 403)).toContain("forbidden");
    const now = await ok<Template>(replace(1));
    expect(now).toMatchObject({ version: 2, parts: 3, files: 1 });
    expect(stored(template.id)).toContain("Neuer Text");
    expect(stored(template.id)).not.toContain("Lageplan");
    expect(
      sql(
        `SELECT string_agg(name, ' ') FROM app.file WHERE template_id = '${template.id}'`,
      ),
    ).toBe("Neu.png");
    expect(await contentOf(made.id)).toBe(before);
  });
});

describe("the storage of the workspace", () => {
  it("counts the files of a template and takes nothing beyond its limit", async () => {
    const empty = Number(sql(`SELECT ${STORED_BYTES}`));
    const template = await saved({ pageId: first.root });
    const size = "Inhalt des Plans".length;
    expect(Number(sql(`SELECT ${STORED_BYTES}`))).toBe(empty + size);
    expect(
      sql(
        `SELECT COALESCE(sum(bytes), 0) = ${STORED_BYTES} FROM app.stored_bytes('${ws.own}')`,
      ),
    ).toBe("t");

    setLimit(`${STORED_BYTES} + ${size - 1}`);
    const before = counts();
    const held = stored(template.id);
    await refused(save({ pageId: first.root, name: "Zweite" }), 507);
    await refused(apply(template.id, { projectId: team.project }), 507);
    await refused(
      call("member", "POST", `/templates/${template.id}/replace`, {
        version: 1,
      }),
      507,
    );
    expect(counts()).toBe(before);
    expect(stored(template.id)).toBe(held);

    // Beyond the limit it still goes, and gives the room back.
    setLimit("1");
    await ok(remove(template.id, 1), 204);
    expect(Number(sql(`SELECT ${STORED_BYTES}`))).toBe(empty);
  });
});

describe("at the same time", () => {
  it("a template that is deleted makes nothing at all", async () => {
    const template = await saved({ pageId: first.root });
    const before = counts().split(" ").slice(2, 4);
    const session = databaseSession();
    try {
      await session.run(
        `BEGIN;\nDELETE FROM app.template WHERE id = '${template.id}';`,
      );
      const answer = apply(template.id, { projectId: team.project });
      expect(await isWaiting("app.hold_template")).toBe("1");
      await session.run("COMMIT;");
      await refused(answer, 404);
    } finally {
      await session.end();
    }
    expect(counts().split(" ").slice(2, 4)).toEqual(before);
    // The answer does not wait until the copies are discarded.
    const left = await waitFor(
      async () =>
        sql(
          `SELECT count(*) FROM app.file_upload WHERE workspace_id = '${ws.own}'`,
        ),
      (count) => count === "0",
      20_000,
      200,
    );
    expect(left).toBe("0");
  });

  it("an original that is deleted leaves a whole template or none", async () => {
    const its = await original();
    const version = sql(
      `SELECT version FROM app.page WHERE id = '${its.root}'`,
    );
    const [answer] = await Promise.all([
      save({ pageId: its.root, name: "Wettlauf" }),
      ok(
        call("member", "DELETE", `/pages/${its.root}`, undefined, {
          "If-Match": version,
        }),
      ),
    ]);
    const text = await answer.text();
    expect([201, 404, 503], text).toContain(answer.status);
    const rows = sql(
      `SELECT (SELECT count(*) FROM app.template_part WHERE workspace_id = '${ws.own}') || ' ' ||
              (SELECT count(*) FROM app.file WHERE workspace_id = '${ws.own}' AND template_id IS NOT NULL)`,
    );
    expect(rows).toBe(answer.status === 201 ? "3 1" : "0 0");
  });
});

describe("the rights", () => {
  it("a guest and other workspaces learn of no template", async () => {
    const template = await saved({ pageId: first.root });
    const [part] = await outline(template.id);
    const image = sql(
      `SELECT id FROM app.file WHERE template_id = '${template.id}'`,
    );
    expect(await list("guest")).toEqual([]);
    expect(await status(call("outsider", "GET", TEMPLATES))).toBe(404);
    for (const who of ["guest", "outsider", "instance"] as const) {
      const at = `/templates/${template.id}`;
      const answers = [
        call(who, "GET", at),
        call(who, "GET", `${at}/parts/${part!.id}/content`),
        call(who, "GET", `/files/${image}/content`),
        call(who, "PATCH", at, { version: 1, name: "X" }),
        remove(template.id, 1, who),
        call(who, "POST", `${at}/replace`, { version: 1 }),
        apply(template.id, { projectId: team.project }, who),
      ];
      for (const answer of answers) expect(await status(answer)).toBe(404);
      expect(
        acting(
          who,
          `SELECT set_config('buketz.template_files', 'on', true) \\g /dev/null
SELECT (SELECT count(*) FROM app.template) + (SELECT count(*) FROM app.template_part) + (SELECT count(*) FROM app.file WHERE template_id IS NOT NULL);`,
        ),
        who,
      ).toBe("0");
    }
    // Neither the own page into another workspace nor a page there.
    await refused(
      call("outsider", "POST", `/workspaces/${ws.other}/templates`, {
        ...{ name: "Fremd", pageId: first.root },
      }),
      404,
    );
    await refused(
      call("member", "POST", `/workspaces/${ws.other}/templates`, {
        ...{ name: "Fremd", pageId: first.root },
      }),
      404,
    );
  });

  it("saving needs whoever manages the place, in a personal area its owner", async () => {
    await refused(save({ pageId: first.root, name: "X" }, "colleague"), 403);
    await refused(save({ pageId: first.root, name: "X" }, "friend"), 404);
    // The member only reads there.
    await refused(save({ pageId: page.inner, name: "X" }), 403);
    await refused(save({ pageId: page.secret, name: "X" }), 404);
    const own = await ok(
      call("friend", "POST", `/personal-areas/${area}/pages`, newPage("Mein")),
      201,
    );
    await refused(save({ pageId: own.id, name: "X" }), 404);
    const template = await saved({ pageId: own.id }, "friend");
    expect(await list("colleague", "?fields=id")).toEqual([
      { id: template.id },
    ]);
  });

  it("changing needs whoever saved it or administers the settings with a second factor", async () => {
    const template = await saved({ pageId: first.child });
    const change = (who: Who, version: number, name: string) =>
      call(who, "PATCH", `/templates/${template.id}`, { version, name });
    await refused(change("colleague", 1, "X"), 403);
    await refused(remove(template.id, 1, "colleague"), 403);
    expect(await refused(change("admin", 1, "X"), 403)).toContain(
      "totp_required",
    );
    expect(await ok<Template>(change("member", 1, "Erster"))).toMatchObject({
      ...{ name: "Erster", version: 2 },
    });
    // What it is called already is no change.
    expect((await ok(change("member", 2, "Erster"))).version).toBe(2);
    await refused(change("member", 1, "Zu spät"), 409);
    await refused(change("member", 2, " "), 400);

    admin(`INSERT INTO app.auth_two_factor (secret, backup_codes, user_id, verified) VALUES ('s', 'b', '${ids.admin}', true);
UPDATE app.auth_user SET two_factor_enabled = true WHERE id = '${ids.admin}';`);
    expect((await ok(change("admin", 2, "Zweiter"))).version).toBe(3);
    // Administering is not managing the place of the original.
    await refused(
      call("admin", "POST", `/templates/${template.id}/replace`, {
        version: 3,
      }),
      403,
    );
    await ok(remove(template.id, 3, "admin"), 204);
    expect(
      sql(
        `SELECT string_agg(e.actor || ' ' || e.action || ' ' || i.title, ',' ORDER BY e.id)
           FROM app.audit_entry e JOIN app.audit_item i ON i.entry_id = e.id
          WHERE e.object_kind = 'template' AND i.object_id = '${template.id}'`,
      ),
    ).toBe(
      "token settings Vorlage,token settings Erster,token settings Zweiter,token settings Zweiter",
    );
  });

  it("using needs somebody who may edit in the target", async () => {
    const { id } = await saved({ pageId: first.child });
    const before = counts();
    await refused(apply(id, { projectId: team.project }, "admin"), 403);
    await refused(apply(id, { teamspaceId: secret }), 404);
    await refused(apply(id, { teamspaceId: randomUUID() }), 404);
    await refused(
      apply(id, { projectId: team.project, parentId: first.root }),
      400,
    );
    await refused(apply(id, { pageId: page.inner }), 403);
    await refused(apply(id, {}), 400);
    expect(counts()).toBe(before);
    expect(await applied(id, { projectId: team.project }, "colleague")).toEqual(
      expect.objectContaining({ pages: 2 }),
    );
  });

  it("a token does nothing beyond its places and levels", async () => {
    const template = await saved({ pageId: first.child });
    const tokenWith = (columns: Record<string, string>) => {
      const value = createApiTokenValue();
      admin(`INSERT INTO app.api_token (user_id, name, token_hash, prefix, ${Object.keys(columns).join(", ")})
  VALUES ('${ids.member}', 'Vorlagen', '${value.hash}', '${value.displayPrefix}', ${Object.values(columns).join(", ")});`);
      return { token: value.token };
    };
    const levels = (projects: string, knowledge: string) => ({
      ...{ projects_level: `'${projects}'`, knowledge_level: `'${knowledge}'` },
      bases_level: "'none'",
    });
    // One that does not reach everything a template can come from learns of none.
    for (const token of [
      tokenWith(levels("none", "manage")),
      tokenWith(levels("manage", "none")),
    ]) {
      expect(await list(token)).toEqual([]);
      await refused(call(token, "GET", `/templates/${template.id}`), 404);
      await refused(
        apply(template.id, { projectId: team.project }, token),
        404,
      );
    }
    const editing = tokenWith(levels("edit", "edit"));
    expect(await list(editing, "?fields=mayChange")).toEqual([
      { mayChange: false },
    ]);
    await refused(save({ pageId: first.child, name: "X" }, editing), 403);
    await refused(remove(template.id, 1, editing), 403);
    await applied(template.id, { projectId: team.project }, editing);
    const mixed = tokenWith(levels("read", "edit"));
    await refused(apply(template.id, { projectId: team.project }, mixed), 403);
    await applied(template.id, { teamspaceId: team.teamspace }, mixed);

    const keeping = tokenWith({
      ...levels("manage", "manage"),
      can_delete: "false",
    });
    expect(await refused(remove(template.id, 1, keeping), 403)).toContain(
      "token_right_missing",
    );
    expect(await saved({ pageId: first.child }, keeping)).toMatchObject({
      createdByAgent: true,
    });
  });

  it("the database refuses what the app does not ask for", async () => {
    const template = await saved({ pageId: first.root });
    const image = sql(
      `SELECT id FROM app.file WHERE template_id = '${template.id}'`,
    );
    for (const statement of [
      `UPDATE app.template SET name = 'X' WHERE id = '${template.id}' RETURNING 'changed'`,
      `DELETE FROM app.template WHERE id = '${template.id}' RETURNING 'deleted'`,
      `SELECT 'file' FROM app.file WHERE id = '${image}'`,
    ]) {
      expect(acting("colleague", `${statement};`), statement).toBe("");
    }
    expect(
      acting("colleague", `SELECT app.empty_template('${template.id}');`),
    ).toContain("may not change the template");
    expect(
      acting(
        "colleague",
        `SELECT app.copy_template_file('${image}', 1, '${randomUUID()}', NULL, '${inner}', 'x', 'x');`,
      ),
    ).toMatch(/ERROR/);
    expect(
      acting("member", "UPDATE app.template_part SET title = 'X';"),
    ).toContain("permission denied");
  });
});

describe("the list", () => {
  it("is found by name and description, by kind and in parts", async () => {
    const names = ["b-Liste", "A-Liste", "c-Rest"];
    for (const name of names) {
      const description = name === "c-Rest" ? "Auch eine LISTE" : "";
      await saved({ pageId: first.leaf, name, description });
    }
    const named = async (query: string) =>
      (await list("friend", `?fields=name${query}`)).map(({ name }) => name);
    expect(await named("")).toEqual(["A-Liste", "b-Liste", "c-Rest"]);
    expect(await named("&search=liste")).toEqual([
      ...["A-Liste", "b-Liste", "c-Rest"],
    ]);
    expect(await named("&search=REST")).toEqual(["c-Rest"]);
    expect(await named("&search=%25")).toEqual([]);
    expect(await named("&kind=board")).toEqual([]);
    const part = await ok<{ data: Template[]; nextCursor: string }>(
      call("friend", "GET", `${TEMPLATES}?limit=2`),
    );
    expect(part.data).toHaveLength(2);
    expect(
      await named(`&limit=2&cursor=${encodeURIComponent(part.nextCursor)}`),
    ).toEqual(["c-Rest"]);
  });

  it("is in the export of the workspace, as far as the account sees it", async () => {
    const template = await saved({ pageId: first.root });
    const exported = async (who: Name) =>
      (
        await ok<{ templates: { id: string }[] }>(
          // Again while other exports of the stack take the places.
          waitFor(
            () => call(who, "GET", `/workspaces/${ws.own}/export`),
            (answer) => answer.status !== 429 && answer.status !== 503,
            60_000,
            500,
          ),
        )
      ).templates;
    const forFriend = await exported("friend");
    expect(forFriend).toMatchObject([
      {
        id: template.id,
        parts: [{ title: "Projektprotokoll" }, {}, {}],
        files: [{ name: "Plan.png", version: 1 }],
      },
    ]);
    expect(JSON.stringify(forFriend)).not.toContain(page.inner);
    expect(JSON.stringify(await exported("member"))).toContain(page.inner);
    expect(await exported("guest")).toEqual([]);
  });
});

describe("an account that is deleted", () => {
  it("leaves its templates to the workspace", async () => {
    const template = await saved({ pageId: first.child });
    admin(
      `UPDATE app.template SET created_by = NULL, created_by_token = NULL WHERE id = '${template.id}';`,
    );
    const [found] = await list(
      "friend",
      "?fields=id,createdBy,version,mayChange",
    );
    expect(found).toEqual({
      ...{ id: template.id, createdBy: null, version: 1, mayChange: false },
    });
  });
});
