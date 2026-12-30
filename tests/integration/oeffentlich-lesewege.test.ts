import { createHmac, randomBytes, randomInt, randomUUID } from "node:crypto";
import { once } from "node:events";
import { globSync, readFileSync } from "node:fs";
import { basename, dirname } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { endpoints } from "@/lib/api/endpoints";
import {
  createBaseApp,
  makeAppPublic,
  previewPublicApp,
  publishBaseApp,
} from "@/lib/apps";
import type { AppDocument } from "@/lib/apps/format";
import {
  guestJoinPath,
  publicFilePath,
  publicSharePath,
  publicSymbolPath,
} from "@/lib/auth/routes";
import { createBase } from "@/lib/bases";
import { createBlockId } from "@/lib/pages/format/ids";
import {
  changePublicShare,
  createGuestLink,
  endPublicShare,
  publish,
  type PublicShare,
  type PublicTarget,
} from "@/lib/shares";
import { got } from "./bases-papierkorb-daten";
import { addEntry, addField, newTable } from "./bases-persoenlich-daten";
import {
  actor,
  admin,
  call,
  ids,
  newPage,
  ok,
  setUp,
  sql,
  tearDown,
  team,
  tokens,
  ws,
  type Doc,
} from "./persoenlicher-bereich-daten";
import {
  baseUrl,
  compose,
  filesScanned,
  psqlConnection,
  psqlSession,
  waitFor,
} from "./stack";

// Without an account exactly what is public can be read, on no way more. Everything around it carries
// a name of its own, and neither these names nor the ids behind them may be in any answer: not of a
// route of the app, not of an operation of the API, and not of the functions of the database that the
// public pages are made of. Pages and files are made over the API, only the operations that publish
// run in this process through psql-db.ts.
vi.mock("@/lib/db", async () => import("./psql-db"));

const run = randomBytes(4).toString("hex");
/** One word that occurs nowhere else. */
const mark = (what: string) => `${what}${run}`;
const hidden = {
  workspace: mark("geheimworkspace"),
  teamspace: mark("geheimort"),
  project: mark("geheimprojekt"),
  base: mark("geheimbase"),
  board: mark("geheimboard"),
  task: mark("geheimaufgabe"),
  parent: mark("geheimmutter"),
  sibling: mark("geheimgeschwister"),
  gone: mark("geheimgeloescht"),
  notShown: mark("geheimnichtgezeigt"),
  elsewhere: mark("geheimanderswo"),
  restricted: mark("geheimeingeschraenkt"),
  deleted: mark("geheimgeloeschtedatei"),
  weblink: mark("geheimweblink"),
  bookmark: mark("geheimlesezeichen"),
  linkText: mark("geheimlinktext"),
  alt: mark("geheimalternativtext"),
  caption: mark("geheimunterschrift"),
  stored: mark("geheimalterstand"),
  member: mark("geheimmitglied"),
  colleague: mark("geheimkollege"),
  owner: mark("geheimowner"),
  appBase: mark("geheimappbase"),
  appTable: mark("geheimapptabelle"),
  appField: mark("geheimappfeld"),
  appPage: mark("geheimappseite"),
  appPart: mark("geheimappbaustein"),
  appValue: mark("geheimappwert"),
};
const TITLE = mark("oeffentlich");
const WORD = mark("inhaltswort");
const CHILD = mark("unterseite");
const LATER = mark("spaeter");
const STOCK = mark("lager");
const PLAN = `${mark("plan")}.txt`;
const PLAN_TEXT = "0123456789";
const OPEN = { teamspace: randomUUID(), name: mark("hilfe") };
/** A public app, whose base stays hidden, with a page that everybody gets and one for nobody. */
const shownApp = {
  ...{ id: "", entry: "" },
  ...{ list: createBlockId(), hidden: createBlockId() },
  ...{ start: createBlockId(), form: createBlockId() },
};
const VALUE = mark("appwert");
const NOTE = "Nicht öffentlich";
const WITHHELD = `<span data-block="withheld">${NOTE}</span>`;

const around: Record<string, string> = {
  workspace: ws.own,
  teamspace: team.teamspace,
  project: team.project,
  base: team.base,
  task: team.task,
  sibling: team.page,
  member: ids.member,
  colleague: ids.colleague,
  owner: ids.owner,
  foreignSymbol: randomUUID(),
  publicBase: randomUUID(),
  publicTable: randomUUID(),
};
const page = {} as Record<
  "shared" | "child" | "later" | "former" | "hostile" | "top" | "gone",
  string
>;
const file = {} as Record<
  "plan" | "notShown" | "elsewhere" | "restricted" | "deleted",
  string
>;
const shares = {} as Record<"page" | "space" | "ended" | "resting", string>;
const symbol = randomUUID();
/** What page.former has, whose own share has ended. */
const formerSymbol = randomUUID();
/** When everything hidden was made. Far ahead, so that no clean-up is due and nothing else says it. */
const MADE = "2087-03-14 05:06:07.891+00";
const madeSaid = [
  "2087-03-14",
  "14.03.2087",
  "14.3.2087",
  "14. märz 2087",
  "14 mar 2087",
  "march 14, 2087",
  String(Math.floor(Date.parse(MADE) / 1000)),
];
let cookie = "";
/** A link for guests to a board, and somebody who came through it. */
const guest = { linkId: "", session: "" };
const GUEST_BOARD = mark("gastboard");
const started = new Date().toISOString();
/** What the app has said since these tests began: everything before may be more than fits. */
const appLogs = () =>
  compose(["logs", "--no-color", "--since", started, "app"]);

const secrets = () => [
  ...Object.values(hidden),
  ...Object.values(around),
  file.notShown,
  file.elsewhere,
  file.restricted,
  file.deleted,
  // The addresses of all accounts.
  "@qatlas-one.test",
  ...madeSaid,
];
const leaksIn = (text: string) => {
  const lower = text.toLowerCase();
  return secrets().filter((secret) => lower.includes(secret));
};
/** Without what the address of the request says itself, which Next.js repeats in its data. */
const leaksBeyond = (path: string, text: string) => {
  const asked = decodeURIComponent(path).toLowerCase();
  return leaksIn(text).filter((leak) => !asked.includes(leak));
};

/** Each one from another address, so that the limits stay out of the way. */
const someAddress = () =>
  `10.${randomInt(100, 200)}.${randomInt(256)}.${randomInt(256)}`;
const visit = (path: string, init: RequestInit = {}) =>
  fetch(new URL(path, baseUrl), {
    redirect: "manual",
    ...init,
    headers: { "X-Forwarded-For": someAddress(), ...init.headers },
  });
/** Everything that an answer says. */
const said = async (response: Response): Promise<string> =>
  [
    ...[...response.headers].map((header) => header.join(": ")),
    await response.text(),
  ].join("\n");
const bodyOf = async (path: string) => {
  const response = await visit(path);
  expect(response.status, path).toBe(200);
  return response.text();
};
/**
 * What a browser shows of the answer, and its headers, without what differs with every request: the
 * nonce, the time and the address itself.
 */
async function shapeOf(path: string, init?: RequestInit) {
  const response = await visit(path, init);
  const policy = response.headers.get("content-security-policy") ?? "";
  const nonce = /'nonce-([^']+)'/.exec(policy)?.[1] ?? "none";
  const plain = (text: string) => text.replaceAll(nonce, "NONCE");
  const text = await response.text();
  // Of a page what it shows. How Next.js cuts the data for its scripts is up to chance.
  const shown = [/<html[^>]*>/, /<title>[^<]*/, /<main[\s\S]*<\/main>/].map(
    (part) => part.exec(text)?.[0],
  );
  return {
    status: response.status,
    headers: [...response.headers]
      .filter(([name]) => name !== "date" && name !== "link")
      .map(([name, value]) => `${name}: ${plain(value)}`),
    body: shown[0] ? shown : text,
  };
}

const token = (share: string) => share.slice("/s/".length);
const create = (title: string, content = "", parentId?: string, at?: string) =>
  ok(
    call("member", "POST", `/teamspaces/${at ?? team.teamspace}/pages`, {
      ...newPage(title, content),
      parentId,
    }),
    201,
  );
const versionOf = (id: string) =>
  Number(sql(`SELECT version FROM app.page WHERE id = '${id}'`));
const upload = (at: string, name: string, content: string) =>
  ok(call("member", "POST", `/${at}/files?name=${name}`, content), 201);
async function open(target: PublicTarget): Promise<PublicShare> {
  const result = await publish(actor("owner"), target);
  if (result.status !== "published") throw new Error(result.status);
  return result.share;
}
/** Whether the workspace allows public shares. Without that they rest. */
const allow = (is: boolean) =>
  admin(
    `UPDATE app.workspace_setting SET public_shares = ${is} WHERE workspace_id = '${ws.own}';`,
  );
/** Shows the base everywhere by the link, as if the worker had made its entries. */
const showBase = (share: string, ...pages: string[]) =>
  admin(
    pages
      .map(
        (id) => `INSERT INTO app.public_base
  (workspace_id, share_id, place_id, page_id, base_id, table_id, definition, print, created_by, due_at, read_at, content)
 VALUES ('${ws.own}', (SELECT id FROM app.public_share WHERE token = '${share}'), '${team.teamspace}', '${id}', '${around.publicBase}',
  '${around.publicTable}', '{}', '', '${ids.owner}', NULL, now(),
  '{"presentation":"table","columns":["Name"],"groups":[{"name":null,"rows":[[{"text":"${STOCK}"}]]}],"more":false}');`,
      )
      .join("\n"),
  );
async function openApp(): Promise<void> {
  const owner = actor("owner");
  const base = got(
    await createBase(owner, ws.own, { name: hidden.appBase }),
    "created",
  ).base.id;
  const table = await newTable(owner, base, hidden.appTable);
  const field = await addField(owner, table, {
    ...{ name: hidden.appField, type: "text" },
  });
  shownApp.entry = await addEntry(owner, table, {
    ...{ [table.name]: VALUE, [field.id]: hidden.appValue },
  });
  const frame = (y: number) => ({ id: createBlockId(), x: 0, y, w: 12, h: 1 });
  const document = {
    version: 1,
    pages: [
      {
        ...{ id: shownApp.list, name: "Liste", kind: "list" },
        tableId: table.id,
        blocks: [
          { ...frame(0), type: "field", fieldId: table.name },
          { ...frame(1), type: "field", fieldId: field.id, visibleTo: [] },
          {
            ...{ ...frame(2), type: "text", text: hidden.appPart },
            visibleTo: [],
          },
        ],
      },
      {
        ...{ id: shownApp.hidden, name: hidden.appPage, kind: "free" },
        ...{ visibleTo: [], blocks: [] },
      },
      {
        ...{ id: shownApp.start, name: "Anmeldung", kind: "free" },
        blocks: [
          {
            ...{ ...frame(0), id: shownApp.form, type: "form" },
            ...{ tableId: table.id, fields: [{ fieldId: table.name }] },
            presets: [{ fieldId: field.id, value: hidden.appValue }],
          },
        ],
      },
    ],
  } as unknown as AppDocument;
  const { id } = got(
    await createBaseApp(owner, base, { name: "Schaufenster", document }),
    "created",
  ).app;
  got(await publishBaseApp(owner, base, id, { version: 1 }), "published");
  const { token } = got(await previewPublicApp(owner, base, id), "ok").preview;
  got(await makeAppPublic(owner, base, id, { token }), "public");
  shownApp.id = id;
  Object.assign(around, {
    ...{ appBase: base, appTable: table.id },
    ...{ appField: field.id, appPage: shownApp.hidden },
  });
}

/** Until the worker has nothing more to do with the content of the pages. */
async function followed(pages: string[]): Promise<void> {
  const list = pages.map((id) => `'${id}'`).join(",");
  const waiting = await waitFor(
    async () =>
      sql(
        `SELECT count(*) FROM app.job WHERE type = 'page_content' AND key IN (${list}) AND status IN ('queued', 'running')`,
      ),
    (count) => count === "0",
    90_000,
    200,
  );
  expect(waiting).toBe("0");
}

beforeAll(async () => {
  setUp();
  admin(`INSERT INTO app.teamspace (id, workspace_id, name) VALUES ('${OPEN.teamspace}', '${ws.own}', '${OPEN.name}');
INSERT INTO app.place_member (place_id, workspace_id, kind, user_id, role_id)
  SELECT '${OPEN.teamspace}', '${ws.own}', 'teamspace', m.user_id, m.role_id FROM app.place_member m WHERE m.place_id = '${team.teamspace}';`);
  const secret = compose([
    "exec",
    "-T",
    "app",
    "printenv",
    "BETTER_AUTH_SECRET",
  ]).trim();
  const session = randomBytes(24).toString("hex");
  const signature = createHmac("sha256", secret)
    .update(session)
    .digest("base64");
  cookie = `qatlas-one.session_token=${encodeURIComponent(`${session}.${signature}`)}; qatlas-one-theme=dark`;
  admin(
    `INSERT INTO app.auth_session (id, expires_at, token, updated_at, user_id) VALUES ('${randomUUID()}', now() + interval '1 hour', '${session}', now(), '${ids.owner}');`,
  );

  const T = `teamspaces/${team.teamspace}`;
  file.plan = (await upload(T, PLAN, PLAN_TEXT)).id;
  file.notShown = (await upload(T, `${hidden.notShown}.txt`, "a")).id;
  file.restricted = (await upload(T, `${hidden.restricted}.txt`, "b")).id;
  file.deleted = (await upload(T, `${hidden.deleted}.txt`, "d")).id;
  file.elsewhere = (
    await upload(`projects/${team.project}`, `${hidden.elsewhere}.txt`, "c")
  ).id;
  await filesScanned(ws.own);

  around.parent = (await create(hidden.parent)).id;
  const inside = `/workspaces/${ws.own}/wissen/${team.teamspace}/seiten/${around.parent}`;
  const absolute = `${new URL(baseUrl).origin}/workspaces/${ws.own}/projekte/${team.project}`;
  page.shared = (await create(TITLE, "", around.parent)).id;
  page.child = (await create(CHILD, `Mehr ${WORD}`, page.shared)).id;
  page.former = (
    await create(
      mark("beendet"),
      `Bisher ${WORD}\n\n::file[x]{file="${file.plan}"}`,
      page.shared,
    )
  ).id;
  page.gone = (await create(hidden.gone, "", page.shared)).id;
  page.hostile = (await create(mark("feindlich"), "x", page.shared)).id;
  page.top = (
    await create(mark("start"), "Willkommen", undefined, OPEN.teamspace)
  ).id;
  const content = [
    `# Kopf ${WORD}`,
    `Mutter :ref[x]{page="${around.parent}"}, Geschwister :ref[x]{page="${team.page}"}, Aufgabe :ref[x]{task="${team.task}"}, Projekt :ref[x]{project="${team.project}"}, Ort :ref[x]{teamspace="${team.teamspace}"}, Person :mention[x]{account="${ids.colleague}"}`,
    `Auch dabei :ref[x]{page="${page.child}"}, anderswo öffentlich :ref[x]{page="${page.top}"}, Datei :ref[x]{file="${file.plan}"}`,
    `Adressen :web[${hidden.weblink}]{href="${absolute}"} und [${hidden.linkText}](${inside}) und [Fremd](https://example.org/)`,
    `::bookmark[${hidden.bookmark}]{href="${absolute}"}`,
    `::bookmark[x]{task="${team.task}"}`,
    `::image[Lageplan]{file="${file.plan}"}`,
    `::image[${hidden.alt}]{file="${file.elsewhere}"}`,
    `::file[x]{file="${file.elsewhere}"}`,
    `::file[x]{file="${file.restricted}"}`,
    `::file[x]{file="${file.deleted}"}`,
  ].join("\n\n");
  const etag = (
    await call("member", "GET", `/pages/${page.shared}/content`)
  ).headers.get("etag")!;
  await ok(
    call(
      "member",
      "PUT",
      `/pages/${page.shared}/content`,
      { content },
      {
        "If-Match": etag,
      },
    ),
  );
  await followed(Object.values(page));

  // What no version of the editor writes today: old titles beside a target, a base, a board and
  // blocks and attributes nobody knows.
  const stale = { title: hidden.stored, name: hidden.stored };
  const block = (type: string, attrs: object, content?: object[]) => ({
    type,
    attrs,
    ...(content && { content }),
  });
  const text = { type: "text", text: hidden.stored };
  admin(`UPDATE app.page_content SET content = '${JSON.stringify({
    formatVersion: 1,
    type: "doc",
    content: [
      block("base", { base: team.base, view: around.foreignSymbol, ...stale }),
      block("board", { board: around.foreignSymbol, ...stale }, [text]),
      block("bookmark", { kind: "page", target: around.parent, ...stale }),
      block(
        "image",
        {
          file: file.elsewhere,
          alt: hidden.alt,
          caption: hidden.caption,
        },
        [text],
      ),
      block("paragraph", { owner: ids.colleague, ...stale }, [
        block("mention", { account: ids.colleague, ...stale }),
        block("reference", { kind: "page", target: team.page, ...stale }),
        block("sticker", { of: team.task, ...stale }),
      ]),
    ],
  })}'::jsonb WHERE page_id = '${page.hostile}';
UPDATE app.workspace SET name = '${hidden.workspace}' WHERE id = '${ws.own}';
UPDATE app.auth_user SET name = '${hidden.member}' WHERE id = '${ids.member}';
UPDATE app.auth_user SET name = '${hidden.colleague}' WHERE id = '${ids.colleague}';
UPDATE app.auth_user SET name = '${hidden.owner}' WHERE id = '${ids.owner}';
UPDATE app.teamspace SET name = '${hidden.teamspace}' WHERE id = '${team.teamspace}';
UPDATE app.project SET name = '${hidden.project}' WHERE id = '${team.project}';
UPDATE app.base SET name = '${hidden.base}' WHERE id = '${team.base}';
UPDATE app.task SET title = '${hidden.task}' WHERE id = '${team.task}';
UPDATE app.page SET title = '${hidden.sibling}' WHERE id = '${team.page}';
UPDATE app.file_version SET scan_state = 'blocked', threat = 'Fund', scanned_at = now() WHERE file_id = '${file.restricted}';
UPDATE app.file SET only_for = '${ids.member}' WHERE id = '${file.restricted}';
UPDATE app.file SET deleted_at = now() WHERE id = '${file.deleted}';
INSERT INTO app.symbol (page_id, workspace_id) VALUES ('${page.child}', '${ws.own}'), ('${page.former}', '${ws.own}'), ('${team.page}', '${ws.own}');
INSERT INTO app.symbol_image (id, symbol_id, content_type, size, sha256, content, scan_state) VALUES
  ('${symbol}', '${page.child}', 'image/png', 1, repeat('0', 64), 'P', 'clean'),
  ('${formerSymbol}', '${page.former}', 'image/png', 1, repeat('0', 64), 'P', 'clean'),
  ('${around.foreignSymbol}', '${team.page}', 'image/png', 1, repeat('0', 64), 'P', 'clean');
UPDATE app.symbol SET shows_image = true, image_id = '${symbol}' WHERE id = '${page.child}';
UPDATE app.symbol SET shows_image = true, image_id = '${formerSymbol}' WHERE id = '${page.former}';
UPDATE app.symbol SET shows_image = true, image_id = '${around.foreignSymbol}' WHERE id = '${team.page}';`);

  admin(`INSERT INTO app.base (id, workspace_id, name) VALUES ('${around.publicBase}', '${ws.own}', 'Bestand');
INSERT INTO app.base_table (id, base_id, workspace_id, name, position) VALUES ('${around.publicTable}', '${around.publicBase}', '${ws.own}', 'T', 1);
UPDATE app.page_content SET content = jsonb_set(content, '{content}', content -> 'content' || '[{"type":"base","attrs":{"base":"${around.publicBase}"}}]')
 WHERE page_id IN ('${page.child}', '${page.former}');`);
  shares.page = (await open({ kind: "page", id: page.shared })).path;
  showBase(token(shares.page), page.child, page.former);
  shares.space = (await open({ kind: "teamspace", id: OPEN.teamspace })).path;
  const ended = await open({ kind: "page", id: page.former });
  await endPublicShare(actor("owner"), ended.id, ended.version);
  shares.ended = ended.path;
  // Added after the page was published.
  page.later = (await create(LATER, `Neu ${WORD}`, page.shared)).id;
  await ok(
    call("member", "DELETE", `/pages/${page.gone}`, undefined, {
      "If-Match": String(versionOf(page.gone)),
    }),
  );
  await followed([page.later]);
  admin(`UPDATE app.auth_user SET created_at = '${MADE}', updated_at = '${MADE}' WHERE id IN (${Object.values(
    ids,
  )
    .map((id) => `'${id}'`)
    .join(",")});
UPDATE app.page SET created_at = '${MADE}' WHERE workspace_id = '${ws.own}';
UPDATE app.page SET deleted_at = '${MADE}' WHERE id = '${page.gone}';
UPDATE app.page_version SET created_at = '${MADE}' WHERE workspace_id = '${ws.own}';
UPDATE app.file SET created_at = '${MADE}' WHERE workspace_id = '${ws.own}';
UPDATE app.file_version SET created_at = '${MADE}' WHERE workspace_id = '${ws.own}';`);
  const newBoard = (name: string) =>
    ok(
      call("member", "POST", `/projects/${team.project}/boards`, { name }),
      201,
    );
  around.board = (await newBoard(hidden.board)).id;
  const link = await createGuestLink(
    actor("owner"),
    (await newBoard(GUEST_BOARD)).id,
    { canDraw: true },
  );
  if (link.status !== "created") throw new Error(link.status);
  guest.linkId = link.link.id;
  const joined = await visit(guestJoinPath(guest.linkId), {
    method: "POST",
    headers: { Origin: new URL(baseUrl).origin },
    body: JSON.stringify({ secret: link.path.split("#")[1], name: "Gast" }),
  });
  expect(joined.status).toBe(200);
  guest.session = /=([\w-]+);/.exec(joined.headers.getSetCookie()[0]!)![1]!;
  // In a workspace that allows none any more.
  const resting = { teamspace: randomUUID(), token: "r".repeat(32) };
  admin(`INSERT INTO app.teamspace (id, workspace_id, name) VALUES ('${resting.teamspace}', '${ws.other}', 'Ruht');
INSERT INTO app.public_share (id, workspace_id, place_id, token, searchable) VALUES (gen_random_uuid(), '${ws.other}', '${resting.teamspace}', '${resting.token}', true);
UPDATE app.workspace_setting SET public_shares = false WHERE workspace_id = '${ws.other}';`);
  shares.resting = publicSharePath(resting.token);
  await openApp();
  Object.assign(around, { gone: page.gone });
}, 300_000);
afterAll(tearDown);

describe("a public page", () => {
  it("shows its tree and content, and says of everything else only that it is not public", async () => {
    const html = await bodyOf(shares.page);
    expect(leaksIn(html)).toEqual([]);
    for (const text of [TITLE, WORD, CHILD, LATER, PLAN, "Lageplan"]) {
      expect(html).toContain(text);
    }
    expect(html).toContain('href="https://example.org/"');
    const child = publicSharePath(token(shares.page), page.child);
    expect(html).toContain(`<a href="${child}">${CHILD}</a>`);
    const plan = publicFilePath(token(shares.page), page.shared, file.plan);
    expect(html).toContain(`<img src="${plan}" alt="Lageplan"`);
    const [content = ""] =
      /<div class="page-content">[\s\S]*?<\/article>/.exec(html) ?? [];
    // Two pages, task, project, teamspace, person, the page of another share, weblink, link, two
    // bookmarks, the image and two files.
    expect(content.match(new RegExp(NOTE, "g"))).toHaveLength(14);
    // The one that the virus scan holds back, without a name.
    expect(
      content.match(/Diese Datei ist gerade nicht verfügbar/g),
    ).toHaveLength(1);
    expect(content).not.toContain("Keine Berechtigung");
  });

  it("does not show what is stored beside a hidden target", async () => {
    const html = await bodyOf(
      publicSharePath(token(shares.page), page.hostile),
    );
    expect(leaksIn(html)).toEqual([]);
    expect(html).toContain(
      `<div class="page-content">${`<p>${WITHHELD}</p>`.repeat(4)}<p>${WITHHELD.repeat(3)}</p></div>`,
    );
  });

  it("belongs to it with every page below, also one that came later", async () => {
    for (const id of [page.child, page.later]) {
      expect(await bodyOf(publicSharePath(token(shares.page), id))).toContain(
        WORD,
      );
    }
    expect(
      await bodyOf(publicSharePath(token(shares.page), page.child)),
    ).toContain(`<td>${STOCK}</td>`);
    const space = await bodyOf(shares.space);
    expect(space).toContain(OPEN.name);
    expect(space).toContain("Willkommen");
    expect(leaksIn(space)).toEqual([]);
    // The name of its own place is none of a shared page.
    expect(await bodyOf(shares.page)).not.toContain(OPEN.name);
  });

  it("stays in no cache and loads nothing from elsewhere", async () => {
    const response = await visit(shares.page);
    const { headers } = response;
    expect(headers.get("cache-control")).toBe("no-store");
    expect(headers.get("referrer-policy")).toBe("no-referrer");
    expect(headers.get("x-robots-tag")).toBe("noindex, nofollow");
    expect(headers.getSetCookie()).toEqual([]);
    const policy = headers.get("content-security-policy")!;
    expect(policy).toContain("default-src 'none'");
    expect(policy).toContain("frame-ancestors 'none'");
    expect(policy).not.toContain("http");
    const html = await response.text();
    const nonce = /'nonce-([^']+)'/.exec(policy)![1];
    const scripts = html.match(/<script[^>]*>/g)!;
    expect(scripts.length).toBeGreaterThan(0);
    for (const script of scripts) expect(script).toContain(`nonce="${nonce}"`);
    const address = publicSharePath(token(shares.page), page.child);
    const data = await visit(address, {
      headers: { RSC: "1" },
      redirect: "follow",
    });
    expect(data.status).toBe(200);
    expect(data.headers.get("content-type")).toContain("text/x-component");
    expect(data.headers.get("cache-control")).toBe("no-store");
    expect(leaksIn(await said(data))).toEqual([]);
  });

  it("is the same for somebody who is signed in", async () => {
    const own = { Cookie: cookie };
    // The session is a good one, elsewhere.
    expect((await visit("/konto", { headers: own })).status).toBe(200);
    for (const path of [
      shares.page,
      publicSharePath(token(shares.page), page.hostile),
      publicSharePath(token(shares.page), around.parent!),
      shares.ended,
    ]) {
      const expected = await shapeOf(path);
      expect(await shapeOf(path, { headers: own }), path).toEqual(expected);
      expect(
        await shapeOf(path, {
          headers: { Authorization: `Bearer ${tokens.owner.token}` },
        }),
        path,
      ).toEqual(expected);
    }
  });

  it("is only read", async () => {
    expect((await visit(shares.page, { method: "HEAD" })).status).toBe(200);
    for (const method of ["POST", "PUT", "PATCH", "DELETE", "OPTIONS"]) {
      const paths = [
        shares.page,
        publicFilePath(token(shares.page), page.shared, file.plan),
      ];
      for (const path of paths) {
        const response = await visit(path, { method });
        expect(response.status, `${method} ${path}`).toBe(405);
      }
    }
  });

  it("is open to search engines only when the share says so", async () => {
    const id = sql(
      `SELECT id FROM app.public_share WHERE page_id = '${page.shared}'`,
    );
    const robots = async (path: string) =>
      (await visit(path)).headers.get("x-robots-tag");
    const at = token(shares.page);
    const listed = [
      shares.page,
      publicSharePath(at, page.child),
      publicFilePath(at, page.shared, file.plan),
      publicSymbolPath(at, symbol),
    ];
    for (const path of listed) {
      expect(await robots(path), path).toBe("noindex, nofollow");
    }
    await changePublicShare(actor("owner"), id, {
      version: 1,
      searchable: true,
    });
    for (const path of listed) expect(await robots(path), path).toBeNull();
    expect(await robots(publicSharePath(at, around.parent!))).toBe(
      "noindex, nofollow",
    );
  });
});

describe("what is not public", () => {
  it("answers the same, whatever the reason", async () => {
    const at = token(shares.page);
    const unknown = await shapeOf(publicSharePath("u".repeat(32)));
    expect(unknown.status).toBe(404);
    expect(unknown.body.toString()).toContain(
      "Diese Seite ist nicht verfügbar",
    );
    for (const path of [
      publicSharePath("u".repeat(32), page.shared),
      shares.ended,
      publicSharePath(token(shares.ended), page.former),
      shares.resting,
      // In the trash, above, beside, in another share, and none at all.
      publicSharePath(at, page.gone),
      publicSharePath(at, around.parent!),
      publicSharePath(at, team.page),
      publicSharePath(at, page.top),
      publicSharePath(at, randomUUID()),
      publicSharePath(at, "x"),
      publicSharePath("x"),
      publicSharePath(at.toUpperCase()),
    ]) {
      expect(await shapeOf(path), path).toEqual(unknown);
      expect(leaksBeyond(path, await said(await visit(path))), path).toEqual(
        [],
      );
    }
  });

  it("opens no file and no image either", async () => {
    const at = token(shares.page);
    const none = await shapeOf(
      publicFilePath("u".repeat(32), page.shared, file.plan),
    );
    expect(none.status).toBe(404);
    for (const path of [
      ...[
        file.notShown,
        file.elsewhere,
        file.restricted,
        file.deleted,
        team.file,
        randomUUID(),
        "x",
      ].map((id) => publicFilePath(at, page.shared, id)),
      publicFilePath(at, page.child, file.plan),
      publicFilePath(at, around.parent!, file.plan),
      publicFilePath(token(shares.ended), page.former, file.plan),
      publicSymbolPath(token(shares.ended), formerSymbol),
      publicFilePath(token(shares.space), page.shared, file.plan),
      publicSymbolPath(at, around.foreignSymbol!),
      publicSymbolPath(token(shares.space), symbol),
      publicSymbolPath(at, randomUUID()),
    ]) {
      expect(await shapeOf(path), path).toEqual(none);
    }
  });

  it("says nothing on another spelling of an address", async () => {
    const at = token(shares.page);
    const unknown = "u".repeat(32);
    const encoded = (text: string) =>
      `%${text.charCodeAt(0).toString(16)}${text.slice(1)}`;
    // Next.js answers these itself, whether there is a share or not.
    for (const link of [at, unknown]) {
      for (const path of [`/s/${link}/`, `/s//${link}`]) {
        const response = await visit(path);
        expect(response.status, path).toBe(308);
        const target = new URL(response.headers.get("location")!, baseUrl);
        expect(target.pathname, path).toBe(publicSharePath(link));
        expect(response.headers.getSetCookie(), path).toEqual([]);
        expect(leaksIn(await said(response)), path).toEqual([]);
      }
    }
    const answer = async (path: string) => {
      const response = await visit(path);
      expect(leaksBeyond(path, await said(response)), path).toEqual([]);
      return response;
    };
    // Whether it counts as the link is up to Next.js. If so, everything holds that holds there.
    const same = await answer(publicSharePath(encoded(at)));
    expect([200, 404]).toContain(same.status);
    expect(same.headers.get("cache-control")).toBe("no-store");
    expect(same.headers.get("referrer-policy")).toBe("no-referrer");
    expect(same.headers.get("x-robots-tag")).toBe("noindex, nofollow");
    for (const path of [
      publicSharePath(encoded(unknown)),
      publicSharePath(encoded(token(shares.ended))),
      `/s/${at}%2F${page.shared}`,
      `/s/${at}%2F..%2F${unknown}`,
      publicSharePath(at, encoded(around.parent!)),
    ]) {
      expect((await answer(path)).status, path).toBe(404);
    }
    // Not the prefix of the public pages, so it needs an account.
    const outside = await answer(`/%73/${at}`);
    expect(outside.status).toBe(307);
    expect(outside.headers.get("location")).toMatch(/\/anmelden$/);
  });

  it("is all of a workspace that allows none any more, until it does again", async () => {
    const at = token(shares.page);
    const paths = [
      shares.page,
      shares.space,
      publicSharePath(at, page.child),
      publicFilePath(at, page.shared, file.plan),
      publicSymbolPath(at, symbol),
    ];
    const answers = async () => {
      const found = [];
      for (const path of paths) found.push((await visit(path)).status);
      return found;
    };
    expect(await answers()).toEqual(paths.map(() => 200));
    allow(false);
    try {
      expect(await answers()).toEqual(paths.map(() => 404));
    } finally {
      allow(true);
    }
    expect(await answers()).toEqual(paths.map(() => 200));
  });
});

describe("the files of a public page", () => {
  const plan = () => publicFilePath(token(shares.page), page.shared, file.plan);

  it("come as elsewhere, also in parts, and stay in no cache", async () => {
    const whole = await visit(plan());
    expect(whole.status).toBe(200);
    const header = (name: string) => whole.headers.get(name);
    expect(header("content-disposition")).toContain(PLAN);
    expect(header("x-content-type-options")).toBe("nosniff");
    expect(header("content-security-policy")).toContain("sandbox");
    expect(header("cache-control")).toBe("no-store");
    expect(header("referrer-policy")).toBe("no-referrer");
    expect(whole.headers.getSetCookie()).toEqual([]);
    expect(await whole.text()).toBe(PLAN_TEXT);
    const part = await visit(plan(), { headers: { Range: "bytes=2-4" } });
    expect(part.status).toBe(206);
    expect(await part.text()).toBe("234");
    const image = await visit(publicSymbolPath(token(shares.page), symbol));
    expect(image.status).toBe(200);
    expect(image.headers.get("content-type")).toBe("image/png");
    expect(image.headers.get("cache-control")).toBe("no-store");
    expect(image.headers.get("content-security-policy")).toContain("sandbox");
  });

  it("are held back while the virus scan has no result", () => {
    const read = `SELECT files::text FROM app.read_public_page('${token(shares.page)}', '${page.shared}');
SELECT count(*) FROM app.read_public_file('${token(shares.page)}', '${page.shared}', '${file.plan}');`;
    const [before, , pending] = psqlSession(
      "postgres",
      `${read}
BEGIN;
UPDATE app.file_version SET scan_state = 'pending', scanned_at = NULL WHERE file_id = '${file.plan}';
UPDATE app.file SET only_for = '${ids.member}' WHERE id = '${file.plan}';
${read}
ROLLBACK;`,
    )
      .split("\n")
      .filter((line) => !/^(BEGIN|UPDATE|ROLLBACK)/.test(line));
    expect(before).toContain(PLAN);
    expect(pending).toContain(file.plan);
    expect(pending).not.toContain(PLAN);
  });

  it("go with the share, also for a browser that knows them", async () => {
    const share = await open({ kind: "page", id: page.former });
    const at = token(share.path);
    const paths = [
      share.path,
      publicFilePath(at, page.former, file.plan),
      publicSymbolPath(at, formerSymbol),
    ];
    for (const path of paths) expect((await visit(path)).status).toBe(200);
    await endPublicShare(actor("owner"), share.id, share.version);
    for (const path of paths) {
      const headers = { "If-None-Match": "*" };
      expect((await visit(path, { headers })).status, path).toBe(404);
    }
    // The same page and file, in the share of the page above.
    const other = publicFilePath(token(shares.page), page.former, file.plan);
    expect((await visit(other)).status).toBe(200);
  });
});

describe("the limit", () => {
  it("lets a page with many images through and ends guessing, per address", async () => {
    const address = someAddress();
    const at = (path: string, from = address) =>
      visit(path, { headers: { "X-Forwarded-For": from } });
    const path = publicFilePath(token(shares.page), page.shared, file.plan);
    for (let part = 0; part < 15; part++) {
      const answers = await Promise.all(
        Array.from({ length: 20 }, async () => (await at(path)).status),
      );
      expect(new Set(answers)).toEqual(new Set([200]));
    }
    // From an hour ahead nothing fills up again.
    sql(`UPDATE app.rate_limit_counter SET available = 0, updated_at = clock_timestamp() + interval '1 hour'
 WHERE key = 'public:address:${address}:requests'`);
    for (const refused of [
      path,
      shares.page,
      publicSharePath("g".repeat(32)),
    ]) {
      const response = await at(refused);
      expect(response.status, refused).toBe(429);
      expect(response.headers.get("cache-control")).toBe("no-store");
    }
    expect((await at(path, someAddress())).status).toBe(200);
    // Whoever reads much can still sign in.
    expect((await at("/anmelden")).status).toBe(200);
  });
});

/** The routes that answer somebody without an account, other than by sending them to the sign-in. */
const ANSWERED: Record<string, number[]> = {
  "/anmelden": [200],
  // Nothing but a challenge without the name of an app, see bot-schutz.test.ts.
  "/anmelden/schutz": [200],
  "/passwort-neu": [200],
  "/passwort-vergessen": [200],
  "/lizenzen": [200],
  "/lizenzen/bibliotheken": [200, 404],
  "/einladung/[token]": [200],
  // It only takes a form.
  "/einladung/annehmen": [405],
  "/sw.js": [200],
  "/manifest.webmanifest": [200],
  "/icon/[iconId]": [200],
  "/apple-icon": [200],
  "/api/health": [200],
  "/api/auth/[...all]": [200],
  "/s/[token]": [200, 404],
  "/s/[token]/[seite]": [200, 404],
  "/s/[token]/[seite]/dateien/[dateiId]": [200, 404],
  "/s/[token]/symbole/[bildId]": [200, 404],
  // Only for what comes in through the domain, see eigene-domain.test.ts.
  "/eigene-domain/[host]": [404],
  "/eigene-domain/[host]/[seite]": [404],
  "/eigene-domain/[host]/dateien/[seite]/[dateiId]": [404],
  "/eigene-domain/[host]/symbole/[bildId]": [404],
  // The same for every link. The rest is for who has come in through it, see board-gast-verbindung.test.ts.
  "/g/[linkId]": [200],
  "/g/[linkId]/beitritt": [405],
  "/g/[linkId]/sitzung": [404],
  "/g/[linkId]/bilder": [405],
  "/g/[linkId]/bilder/[dateiId]": [404],
  // A public app or the sign-in in its place, and what a device needs: the same without an app, see
  // apps-adresse.test.ts. 404 only for a page that a public app does not show.
  "/a/[adresse]": [200],
  "/a/[adresse]/[pageId]": [200, 404],
  // None of the two is an app with a picture.
  "/a/[adresse]/anmeldebild": [404],
  "/a/[adresse]/manifest.webmanifest": [200],
  "/a/[adresse]/symbol/[art]": [200],
  "/app-anmeldung/[...ziel]": [404],
  "/app-oeffentlich/[adresse]": [404],
  "/app-oeffentlich/[adresse]/[pageId]": [404],
  // What the pages of a public app load, see apps-oeffentlich-wege.test.ts.
  "/app-daten/[appId]/[...teile]": [200, 404],
  // Without the address of a subscription there is no calendar, see kalender-abo.test.ts.
  "/kalender/[file]": [404],
};
/** What the session of a guest opens beyond that. */
const FOR_GUESTS: Record<string, number[]> = {
  "/g/[linkId]/sitzung": [200, 404],
};

/** Every file that makes Next.js answer an address, with the name of what it makes. */
const ROUTE_FILE =
  /^(?:page|route|(sitemap|robots|manifest|favicon|(?:apple-)?icon\d*|(?:opengraph|twitter)-image\d*))\.[jt]sx?$/;
const METADATA: Record<string, string> = {
  sitemap: "sitemap.xml",
  robots: "robots.txt",
  manifest: "manifest.webmanifest",
};
function routeOf(path: string): string[] {
  const found = ROUTE_FILE.exec(basename(path));
  if (!found) return [];
  const at = dirname(path).replace(/^src\/app/, "");
  const name = found[1];
  if (!name) return [at];
  const isSeveral = readFileSync(path, "utf8").includes(
    "generateImageMetadata",
  );
  return [`${at}/${METADATA[name] ?? name}${isSeveral ? "/[iconId]" : ""}`];
}

describe("without an account", () => {
  /** What stands for a parameter of a route: everything that somebody could know or guess. */
  const values = (route: string, name: string): string[] => {
    switch (name) {
      case "token":
        return route.startsWith("/s/")
          ? [...Object.values(shares).map(token), "u".repeat(32)]
          : ["u".repeat(32)];
      case "host":
        return ["docs.kunde.test", new URL(baseUrl).hostname];
      case "linkId":
        return [guest.linkId, randomUUID()];
      case "seite":
        return [
          page.shared,
          page.child,
          page.former,
          page.hostile,
          page.gone,
          page.top,
          around.parent!,
          team.page,
        ];
      case "dateiId":
        return Object.values(file);
      case "bildId":
      case "imageId":
        return [symbol, formerSymbol, around.foreignSymbol!];
      case "iconId":
        return ["192", "512", "maskable"];
      case "all":
        return ["get-session"];
      case "adresse":
      case "ziel":
        return ["lager", randomUUID(), shownApp.id];
      case "art":
        return ["180", "192", "512", "maskable"];
      case "id":
        return [ws.own];
      case "projectId":
        return [team.project];
      case "teamspaceId":
        return [team.teamspace];
      case "baseId":
        return [team.base];
      case "taskId":
        return [team.task];
      case "pageId":
        return route.startsWith("/a/")
          ? [shownApp.list, shownApp.hidden, page.shared]
          : [page.shared];
      case "file":
        return [`${"u".repeat(43)}.ics`];
      case "fileId":
        return [file.plan];
      case "channelId":
        return [
          sql(
            `SELECT id FROM app.chat_channel WHERE workspace_id = '${ws.own}' AND is_general`,
          ),
        ];
      case "bereich":
        return ["synonyme"];
      case "teile":
        return route.startsWith("/app-daten/")
          ? [shownApp.list, shownApp.hidden, shownApp.start].flatMap((id) => [
              `pages/${id}/entries`,
              `pages/${id}/entries/${shownApp.entry}`,
              `pages/${id}/entries?sort=values.${around.appField}`,
              `pages/${id}/entries?filter=${hidden.appValue}`,
              `pages/${id}/blocks/${shownApp.form}/challenge`,
              `pages/${id}/blocks/${shownApp.form}/fields/${around.appField}/choices`,
              `pages/${id}/blocks/${shownApp.form}/submissions`,
              `pages/${id}/blocks/${shownApp.form}/own-entry`,
              `pages/${id}/blocks/${shownApp.form}/own-entry/challenge`,
              `pages/${id}/blocks/${shownApp.form}/own-entry/changes`,
            ])
          : ["pages/aaaaaaaaaaaa/entries"];
      case "boardId":
        return [around.board!];
      case "appId":
        return route.startsWith("/app-daten/")
          ? [shownApp.id, randomUUID()]
          : [randomUUID()];
      // None of these exists here.
      case "entryId":
      case "folderId":
      case "groupId":
      case "importId":
      case "inspectionId":
      case "notificationId":
      case "personalId":
      case "personId":
      case "roleId":
      case "tableId":
        return [randomUUID()];
      default:
        throw new Error(`Nothing stands for [${name}] of ${route}`);
    }
  };

  it.each([
    ["nobody", false],
    ["a guest of a board", true],
  ])(
    "every route of the app says nothing of what is hidden to %s",
    async (_, isGuest) => {
      // A browser sends it to its own link alone.
      const headers: Record<string, string> = isGuest
        ? {
            Cookie: `qatlas-one-gast=${guest.session}`,
            Authorization: `Bearer ${guest.session}`,
          }
        : {};
      const routes = new Set(
        globSync("src/app/**/*.{ts,tsx,js,jsx}")
          .flatMap(routeOf)
          .filter((path) => !path.startsWith("/api/v1/"))
          // Slots and intercepted routes show the page of another address.
          .filter((path) => !/\/@|\/\(\.+\)/.test(path))
          .map((path) => path.replace(/\/\([\w-]+\)/g, "") || "/"),
      );
      expect(routes.size).toBeGreaterThan(80);
      // Those that the search for route files has to find.
      expect([...routes]).toEqual(
        expect.arrayContaining(Object.keys(ANSWERED)),
      );
      const opened = new Set<string>();
      const problems: string[] = [];
      for (const route of routes) {
        let paths = [route];
        for (const [part, name] of route.matchAll(/\[(?:\.{3})?(\w+)\]/g)) {
          paths = paths.flatMap((it) =>
            values(route, name!).map((value) => it.replace(part, value)),
          );
        }
        for (const path of paths) {
          const response = await visit(path, { headers });
          const { status } = response;
          if (status === 200) opened.add(route);
          const isKept =
            status === 401 ||
            (status === 307 &&
              // The former address of an app leads to its sign-in.
              /\/(anmelden|a\/[0-9a-f-]{36}(\/[^/]+)?)$/.test(
                response.headers.get("location") ?? "",
              ));
          const answers =
            (isGuest ? FOR_GUESTS[route] : undefined) ?? ANSWERED[route];
          if (!(answers?.includes(status) ?? isKept)) {
            problems.push(`${path} answers with ${status}`);
          }
          const leaks = leaksBeyond(path, await said(response));
          if (leaks.length > 0) problems.push(`${path}: ${leaks.join(", ")}`);
          if (/^\/([sg]|app-daten)\//.test(route)) {
            expect(response.headers.get("cache-control"), path).toBe(
              "no-store",
            );
            expect(response.headers.getSetCookie(), path).toEqual([]);
          }
        }
      }
      expect(problems).toEqual([]);
      // Otherwise nothing of what a public route says was looked at.
      expect(
        [...routes].filter(
          (it) =>
            /^\/(s|a|app-daten)\//.test(it) &&
            it !== "/a/[adresse]/anmeldebild" &&
            !opened.has(it),
        ),
      ).toEqual([]);
      expect(opened.has("/g/[linkId]/sitzung")).toBe(isGuest);
    },
  );

  it("no reading operation of the API answers at all", async () => {
    const reads = endpoints.filter(({ method }) => method === "GET");
    expect(reads.length).toBeGreaterThan(100);
    const known: Record<string, string> = {
      workspaceId: ws.own,
      projectId: team.project,
      teamspaceId: team.teamspace,
      baseId: team.base,
      taskId: team.task,
      pageId: page.shared,
      fileId: file.plan,
      boardId: around.board!,
    };
    const answered: string[] = [];
    for (const { path } of reads) {
      const address = path.replace(
        /\{(\w+)\}/g,
        (_, name: string) => known[name] ?? randomUUID(),
      );
      const response = await visit(address);
      const text = await said(response);
      if (response.status !== 401 || leaksIn(text).length > 0) {
        answered.push(`${response.status} ${address}`);
      }
      // The token of a share is none for the API.
      const asShare = await visit(address, {
        headers: { Authorization: `Bearer ${token(shares.page)}` },
      });
      if (asShare.status !== 401) answered.push(`with the link ${address}`);
      await asShare.body?.cancel();
      // Neither is the session of a guest, whichever way it comes.
      const asGuest = await visit(address, {
        headers: { Cookie: `qatlas-one-gast=${guest.session}` },
      });
      if (asGuest.status !== 401) answered.push(`as a guest ${address}`);
      await asGuest.body?.cancel();
    }
    expect(answered).toEqual([]);
  });

  it("the functions behind the public pages give nothing for another link", async () => {
    type Of = { page: string; file: string; symbol: string; base: string };
    const calls = (link: string, of: Of) => [
      `SELECT count(*) FROM (SELECT app.read_public_tree(${link}) t) x WHERE t IS NOT NULL`,
      `SELECT count(*) FROM app.read_public_page(${link}, '${of.page}')`,
      `SELECT count(*) FROM app.read_public_file(${link}, '${of.page}', '${of.file}')`,
      `SELECT count(*) FROM app.read_public_symbol(${link}, '${of.symbol}')`,
      `SELECT count(*) FROM (SELECT app.is_public_searchable(${link}, '${of.page}') s) x WHERE s`,
      `SELECT count(*) FROM app.read_public_base(${link}, '${of.base}', 1000)`,
    ];
    const ofShared = {
      page: page.shared,
      file: file.plan,
      symbol,
      base: page.child,
    };
    const ofFormer = {
      page: page.former,
      file: file.plan,
      symbol: formerSymbol,
      base: page.former,
    };
    const ask = (link: string, of: Of = ofShared) =>
      psqlSession("buketz_app", `${calls(link, of).join(";\n")};`).split("\n");
    const everything = ["1", "1", "1", "1", "1", "1"];
    const nothing = ["0", "0", "0", "0", "0", "0"];
    const right = token(shares.page);
    admin(
      `UPDATE app.public_share SET searchable = true WHERE page_id = '${page.shared}';`,
    );
    expect(ask(`'${right}'`)).toEqual(everything);
    expect(ask(`'${right}'`, ofFormer)).toEqual(everything);

    // With a page, a file and an image that the link gave until then.
    const {
      id: ending,
      version,
      path,
    } = await open({ kind: "page", id: page.former });
    admin(
      `UPDATE app.public_share SET searchable = true WHERE id = '${ending}';`,
    );
    showBase(token(path), page.former);
    expect(ask(`'${token(path)}'`, ofFormer)).toEqual(everything);
    // The change of searchable counted as well.
    await endPublicShare(actor("owner"), ending, version + 1);
    expect(ask(`'${token(path)}'`, ofFormer)).toEqual(nothing);
    expect(ask(`'${token(shares.ended)}'`, ofFormer)).toEqual(nothing);
    allow(false);
    try {
      expect(ask(`'${right}'`)).toEqual(nothing);
      expect(ask(`'${right}'`, ofFormer)).toEqual(nothing);
    } finally {
      allow(true);
    }
    expect(ask(`'${right}'`)).toEqual(everything);

    const id = sql(
      `SELECT id FROM app.public_share WHERE page_id = '${page.shared}'`,
    );
    for (const link of [
      "NULL",
      "''",
      `'${right.toUpperCase()}'`,
      `'${right.slice(0, -1)}'`,
      `'${right.slice(0, -1)}_%'`,
      `'${id}'`,
      `'${token(shares.resting)}'`,
    ]) {
      expect(ask(link), link).toEqual(nothing);
    }
    expect(ask(`'${token(shares.space)}'`)).toEqual([
      "1",
      "0",
      "0",
      "0",
      "0",
      "0",
    ]);
    // A function that takes a link has to be asked here, or must not be called by the app.
    expect(
      sql(`SELECT string_agg(p.proname, ',' ORDER BY p.proname) FROM pg_proc p
 WHERE p.pronamespace = 'app'::regnamespace AND 'link' = ANY (p.proargnames) AND p.proargtypes[0] = 'text'::regtype
   AND has_function_privilege('buketz_app', p.oid, 'EXECUTE')`),
    ).toBe(
      "is_public_searchable,read_public_base,read_public_file,read_public_page,read_public_symbol,read_public_tree",
    );
    // The same for a public app: apps-oeffentlich.test.ts, apps-oeffentlich-formular.test.ts,
    // apps-oeffentlich-aendern.test.ts and bot-schutz.test.ts ask all of these.
    expect(
      sql(`SELECT string_agg(p.proname, ',' ORDER BY p.proname) FROM pg_proc p
 WHERE p.pronamespace = 'app'::regnamespace AND p.proname ~ '_public$' AND p.prorettype <> 'trigger'::regtype
   AND has_function_privilege('buketz_app', p.oid, 'EXECUTE')`),
    ).toBe(
      "app_entries_public,app_entry_file_public,app_form_choices_public,app_form_state_public,app_formula_sources_public,app_formulas_public,app_own_entry_public,app_turnstile_public,app_view_chart_public,app_view_summary_public,change_app_own_entry_public,finish_app_form_public,hold_app_form_public,hold_app_own_entry_public,keep_app_edit_link_public,keep_app_results_public,open_app_public,send_app_form_public",
    );
    // The same for the session of a guest of a board: board-gast.test.ts asks all of these.
    expect(
      sql(`SELECT string_agg(p.proname, ',' ORDER BY p.proname) FROM pg_proc p
 WHERE p.pronamespace = 'app'::regnamespace AND p.proargnames && ARRAY['session', 'sessions'] AND p.proargtypes[0] <> 'uuid[]'::regtype
   AND has_function_privilege('buketz_app', p.oid, 'EXECUTE')`),
    ).toBe(
      "begin_drawing_as_guest,begin_guest_image,draw_as_guest,join_board_as_guest,live_board_guests,note_files_of_guest,read_board_as_guest,read_board_changes_as_guest,read_board_image_as_guest,refuse_board_guest,release_guest_image,save_board_before_guest",
    );
    // Without an account the tables themselves show nothing of it.
    expect(
      psqlSession(
        "buketz_app",
        `SELECT (SELECT count(*) FROM app.public_share), (SELECT count(*) FROM app.page WHERE id = '${page.shared}'),
  (SELECT count(*) FROM app.page_content WHERE page_id = '${page.shared}'), (SELECT count(*) FROM app.file WHERE id = '${file.plan}'),
  (SELECT count(*) FROM app.symbol WHERE workspace_id = '${ws.own}'), (SELECT count(*) FROM app.public_marks('${ws.own}')),
  (SELECT count(*) FROM app.public_base);`,
      ),
    ).toBe("0|0|0|0|0|0|0");
  });

  it("an error is no answer about the share, holds up nobody else and names no link in the log", async () => {
    const at = token(shares.page);
    const failures = () => appLogs().split("public share not checked").length;
    const before = failures();
    const lock = psqlConnection("postgres");
    const locked = once(lock.stdout!, "data");
    lock.stdin!.write(
      // Ends by itself, or a failure below would leave every later statement waiting.
      "SET idle_in_transaction_session_timeout = '60s';\nBEGIN;\nLOCK TABLE app.public_share IN ACCESS EXCLUSIVE MODE;\nSELECT 'locked';\n",
    );
    expect(String((await locked)[0])).toContain("locked");
    try {
      // More than there are connections for them.
      const files = Array.from({ length: 8 }, () =>
        visit(publicFilePath(at, page.shared, file.plan)),
      );
      const pages = [shares.page, shares.ended].map((path) => visit(path));
      // Not a page of the app: its frame reads what is public and would wait for the lock itself.
      await ok(call("member", "GET", `/pages/${page.shared}`));
      for (const response of await Promise.all([...files, ...pages])) {
        expect(response.status).toBe(500);
        expect(response.headers.get("cache-control")).toBe("no-store");
        const text = await said(response);
        expect(leaksIn(text)).toEqual([]);
        expect(text).not.toMatch(/read_public|statement timeout|exceeded/);
      }
      for (const response of await Promise.all(files)) {
        expect([...response.headers].join().includes(at)).toBe(false);
      }
    } finally {
      const closed = once(lock, "close");
      lock.stdin!.end("ROLLBACK;\n");
      await closed;
    }
    expect((await visit(shares.page)).status).toBe(200);

    // The log holds what went wrong while reading, so the links would be here.
    expect(failures()).toBeGreaterThan(before);
    const logs = appLogs();
    for (const share of Object.values(shares)) {
      expect(logs.includes(token(share))).toBe(false);
    }
  });
});

it("a page that is moved away or deleted is gone at once", async () => {
  const at = token(shares.page);
  const moved: Doc = await create(mark("wandert"), WORD, page.shared);
  const path = publicSharePath(at, moved.id);
  expect((await visit(path)).status).toBe(200);
  await ok(
    call("member", "PUT", `/pages/${moved.id}/position`, {
      version: versionOf(moved.id),
      parentId: around.parent,
    }),
  );
  expect((await visit(path)).status).toBe(404);
  expect(await bodyOf(shares.page)).not.toContain(mark("wandert"));
});
