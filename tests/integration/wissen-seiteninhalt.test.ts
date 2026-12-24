import { randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApiTokenValue } from "@/lib/tokens/token";
import {
  baseUrl,
  killWorker,
  psql,
  psqlSession,
  startWorker,
  waitFor,
} from "./stack";

// The content of pages: read in three formats, joined when several write, and kept from everybody
// without the right. Everything is created and removed with SQL.
const run = randomBytes(4).toString("hex");
const names = [
  "anna", // edits the project and the teamspace, the only one in the hidden project
  "ben", // edits the project
  "reader", // reads the project
  "leaver", // edits the project until a test takes that away
  "outsider", // manages a project in another workspace
  "stranger", // account without any workspace
] as const;
type Name = (typeof names)[number];
const byName = <T>(make: (n: Name) => T) =>
  Object.fromEntries(names.map((n) => [n, make(n)])) as Record<Name, T>;
const ids = byName(() => randomUUID());
const tokens = byName(() => createApiTokenValue());
const elsewhere = createApiTokenValue(); // anna, for the hidden project
const ws = { own: randomUUID(), other: randomUUID() };
const project = randomUUID();
const teamspace = randomUUID();
const hidden = randomUUID();
const foreign = randomUUID();
const type = randomUUID();
/** What a page can point to in the hidden project, and an image in the project itself. */
const target = {
  page: randomUUID(),
  task: randomUUID(),
  trashed: randomUUID(),
  file: randomUUID(),
  image: randomUUID(),
};
/** Pages from before there were blocks: their content is the text of their version. */
const legacy = {
  mixed: randomUUID(),
  written: randomUUID(),
  raced: randomUUID(),
};
const MIXED = `# Alt

:ref[?]{page="${target.page}"} :ref[?]{task="${target.task}"} :ref[?]{task="${target.trashed}"}

:ref[?]{project="${hidden}"} :ref[?]{teamspace="${teamspace}"} :ref[?]{file="${target.file}"}

:mention[?]{account="${ids.ben}"} :mention[?]{account="${ids.outsider}"}

<script>alert(1)</script>
`;
const userList = names.map((n) => `'${ids[n]}'`).join(",");

type Who = Name | { token: string };
type Written = {
  revision: number;
  blocks: { id: string; type: string; change: string }[];
  merged: string[];
  notes: { code: string; line: number }[];
};
type Page = { id: string; version: number; revision: number };
const tokenOf = (who: Who) =>
  typeof who === "string" ? tokens[who].token : who.token;
const pagesUrl = `/api/v1/projects/${project}/pages`;
const pageUrl = (id: string) => `/api/v1/pages/${id}`;
const contentUrl = (id: string) => `${pageUrl(id)}/content`;

const get = (url: string, who: Who = "anna") =>
  fetch(new URL(url, baseUrl), {
    headers: { Authorization: `Bearer ${tokenOf(who)}` },
  });
const send = (
  method: "POST" | "PATCH" | "PUT",
  url: string,
  body: object | string,
  who: Who = "anna",
  headers: Record<string, string> = {},
) =>
  fetch(new URL(url, baseUrl), {
    method,
    headers: {
      Authorization: `Bearer ${tokenOf(who)}`,
      "Content-Type":
        typeof body === "string" ? "text/markdown" : "application/json",
      "Idempotency-Key": randomUUID(),
      ...headers,
    },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
async function ok<T>(response: Response, status = 200): Promise<T> {
  const body = await response.json();
  expect(response.status, JSON.stringify(body)).toBe(status);
  return body;
}
async function refusal(response: Response, status: number, code: string) {
  const body = await response.json();
  expect(response.status, JSON.stringify(body)).toBe(status);
  expect(body.error.code).toBe(code);
  return body.error;
}
const create = async (content: string, who?: Who) =>
  ok<Page & Written>(
    await send("POST", pagesUrl, { title: "Seite", type, content }, who),
    201,
  );
/** Writes on the base of a revision. */
const put = (
  id: string,
  revision: number,
  content: string,
  who?: Who,
  headers: Record<string, string> = {},
) =>
  send("PUT", contentUrl(id), content, who, {
    "If-Match": `"${revision}"`,
    ...headers,
  });
async function read(id: string, who?: Who) {
  const response = await get(contentUrl(id), who);
  expect(response.status).toBe(200);
  return {
    text: await response.text(),
    revision: Number(response.headers.get("etag")!.slice(1, -1)),
  };
}
type Block = { type: string; attrs?: { id: string }; content?: Block[] };
const blocksOf = async (id: string) =>
  (await ok<Block>(await get(`${contentUrl(id)}?format=json`))).content!;
const sql = (text: string) => psql("postgres", text);
/** What is stored about the content of the pages, to show that a refusal changed nothing. */
const state = () =>
  sql(
    `SELECT ${["page_version", "page_head", "page_state", "page_change"]
      .map(
        (table) =>
          `(SELECT md5(coalesce(string_agg(t::text, ';' ORDER BY t::text), '')) FROM app.${table} t WHERE workspace_id = '${ws.own}')`,
      )
      .join(" || ")}`,
  );

beforeAll(() => {
  const role = (key: string) =>
    `(SELECT id FROM app.role WHERE workspace_id IS NULL AND key = '${key}')`;
  const at = (
    place: string,
    kind: string,
    n: Name,
    key: string,
    workspace = ws.own,
  ) =>
    `('${place}', '${workspace}', '${kind}', '${ids[n]}', ${role(`project_${key}`)})`;
  const page = (id: string, place: string, title: string, content: string) =>
    `INSERT INTO app.page (id, workspace_id, place_id, position, title, type_id, created_by)
  VALUES ('${id}', '${ws.own}', '${place}', 1, '${title}', '${type}', '${ids.anna}');
INSERT INTO app.page_version (page_id, workspace_id, number, title, type_id, content, created_by)
  VALUES ('${id}', '${ws.own}', 1, '${title}', '${type}', '${content}', '${ids.anna}');`;
  const file = (id: string, place: string, name: string) =>
    `INSERT INTO app.file (id, workspace_id, project_id, name) VALUES ('${id}', '${ws.own}', '${place}', '${name}');
INSERT INTO app.file_version (file_id, workspace_id, number, name, content_type, size, sha256, storage_key)
  VALUES ('${id}', '${ws.own}', 1, '${name}', 'image/png', 0, repeat('0', 64), '${id.slice(0, 2)}/${id.slice(2, 4)}/${id.replaceAll("-", "")}');`;
  const task = (id: string, title: string, deleted: string) =>
    `INSERT INTO app.task_project (task_id, project_id, workspace_id) VALUES ('${id}', '${hidden}', '${ws.own}');
INSERT INTO app.task (id, workspace_id, title, deleted_at, status_id)
  SELECT '${id}', '${ws.own}', '${title}', ${deleted}, id FROM app.task_status WHERE workspace_id = '${ws.own}' AND is_default_done;`;
  const out = psqlSession(
    "postgres",
    `INSERT INTO app.auth_user (id, name, email, email_verified) VALUES
  ${names.map((n) => `('${ids[n]}', 'Name ${n}', '${n}-inhalt-${run}@buketz.test', true)`).join(",")};
INSERT INTO app.workspace (id, name) VALUES ('${ws.own}', 'Inhalt 1 ${run}'), ('${ws.other}', 'Inhalt 2 ${run}');
INSERT INTO app.workspace_member (workspace_id, user_id, role_id) VALUES
  ${(["anna", "ben", "reader", "leaver"] as const).map((n) => `('${ws.own}', '${ids[n]}', ${role("member")})`).join(",")},
  ('${ws.other}', '${ids.outsider}', ${role("member")});
INSERT INTO app.project (id, workspace_id, name) VALUES
  ('${project}', '${ws.own}', 'P'), ('${hidden}', '${ws.own}', 'Geheimes Projekt'), ('${foreign}', '${ws.other}', 'F');
INSERT INTO app.teamspace (id, workspace_id, name) VALUES ('${teamspace}', '${ws.own}', 'Geheimer Teamspace');
INSERT INTO app.place_member (place_id, workspace_id, kind, user_id, role_id) VALUES
  ${[
    at(project, "project", "anna", "manager"),
    at(hidden, "project", "anna", "manager"),
    at(teamspace, "teamspace", "anna", "manager"),
    at(project, "project", "ben", "editor"),
    at(project, "project", "reader", "viewer"),
    at(project, "project", "leaver", "editor"),
    at(foreign, "project", "outsider", "manager", ws.other),
  ].join(",")};
INSERT INTO app.page_type (id, workspace_id, name, position) VALUES ('${type}', '${ws.own}', 'Plan', 2);
INSERT INTO app.api_token (user_id, name, token_hash, prefix) VALUES
  ${names.map((n) => `('${ids[n]}', 'inhalt ${run}', '${tokens[n].hash}', 'x')`).join(",")};
INSERT INTO app.api_token (user_id, name, token_hash, prefix, workspace_ids, project_ids) VALUES
  ('${ids.anna}', 'p ${run}', '${elsewhere.hash}', 'p', '{}', '{${hidden}}');
BEGIN;
${page(target.page, hidden, "Geheime Seite", "")}
${page(legacy.mixed, project, "Alt", MIXED)}
${page(legacy.written, project, "Alt", "# Alt\n\nerster Absatz\n\nzweiter Absatz\n")}
${page(legacy.raced, project, "Alt", "erster Absatz\n\nzweiter Absatz\n")}
${file(target.file, hidden, "geheim.png")}
${file(target.image, project, "bild.png")}
${task(target.task, "Geheime Aufgabe", "NULL")}
${task(target.trashed, "Gelöschte Aufgabe", "now()")}
COMMIT;`,
  );
  expect(out).not.toContain("ERROR");
});

afterAll(() => {
  const out = psqlSession(
    "postgres",
    `DELETE FROM app.auth_rate_limit WHERE key LIKE '%|/api/v1' AND split_part(key, '|', 1) IN
  (SELECT id::text FROM app.api_token WHERE user_id IN (${userList}));
DELETE FROM app.job WHERE key IN (SELECT id::text FROM app.page WHERE workspace_id = '${ws.own}');
DELETE FROM app.workspace WHERE id IN ('${ws.own}', '${ws.other}');
DELETE FROM app.auth_user WHERE id IN (${userList});
SELECT 'left ' || (SELECT count(*) FROM app.page_head WHERE workspace_id = '${ws.own}')
  + (SELECT count(*) FROM app.page_state WHERE workspace_id = '${ws.own}')
  + (SELECT count(*) FROM app.page_change WHERE workspace_id = '${ws.own}');`,
  );
  expect(out).toBe("left 0");
});

describe("reading and writing", () => {
  it("stores the content of a new page as blocks and shows it in three formats", async () => {
    const markdown = `:::style{color="red"}\nRot\n:::\n\n- eins zwei drei\n\n::image[Bild]{file="${target.image}"}\n`;
    const page = await create(`${markdown}\n<b>x</b>\n`);
    expect(page).toMatchObject({
      version: 1,
      revision: 1,
      notes: [
        { code: "html_as_text", line: 9 },
        { code: "html_as_text", line: 9 },
      ],
      omittedNotes: 0,
    });
    const text = await get(contentUrl(page.id), "reader");
    expect(text.headers.get("content-type")).toBe(
      "text/markdown; charset=utf-8",
    );
    expect(text.headers.get("etag")).toBe('"1"');
    const shown = await text.text();
    const blocks = await blocksOf(page.id);
    const image = blocks.find((block) => block.type === "image")!;
    expect(shown).toContain(':::style{color="red"}\nRot\n:::');
    expect(shown).toContain(`#${image.attrs!.id}`);
    expect(shown).toContain("\\<b>x");

    const html = await get(`${contentUrl(page.id)}?format=html`, "reader");
    expect(html.headers.get("etag")).toBe('"1"');
    expect(html.headers.get("content-type")).toBe("text/html; charset=utf-8");
    expect(html.headers.get("content-security-policy")).toContain("sandbox");
    expect(html.headers.get("x-content-type-options")).toBe("nosniff");
    expect(html.headers.get("cache-control")).toBe("no-store");
    const markup = await html.text();
    expect(markup).toContain('data-color="red"');
    expect(markup).toContain(`/api/v1/files/${target.image}/content`);
    expect(markup).not.toContain("<b>");
    await refusal(
      await get(`${contentUrl(page.id)}?format=pdf`),
      400,
      "invalid_request",
    );

    // One paragraph is different, everything else stays what it was. Title and version too.
    const written = await ok<Written>(
      await put(page.id, 1, shown.replace("drei", "vier"), "ben"),
    );
    expect(written).toEqual({
      revision: 2,
      blocks: [
        { id: expect.any(String), type: "paragraph", change: "changed" },
      ],
      merged: [],
      notes: [],
      omittedNotes: 0,
    });
    const after = await blocksOf(page.id);
    expect(after.map(({ attrs }) => attrs)).toEqual(
      blocks.map(({ attrs }) => attrs),
    );
    expect(await ok(await get(pageUrl(page.id)))).toMatchObject({
      version: 1,
      revision: 2,
      updatedBy: ids.anna,
    });
    // The same again is no change.
    const same = await read(page.id);
    expect(await ok<Written>(await put(page.id, 2, same.text))).toMatchObject({
      revision: 2,
      blocks: [],
    });
  });

  it("leaves one job per page, and nothing in the changes of the workspace", async () => {
    const page = await create("eins");
    const changes = `/api/v1/workspaces/${ws.own}/changes`;
    const { nextCursor } = await ok<{ nextCursor: string }>(await get(changes));
    await ok(await put(page.id, 1, "zwei"));
    await ok(await put(page.id, 2, "drei", "ben"));
    const jobs = sql(
      `SELECT string_agg(concat_ws(' ', type, status, payload,
                run_at BETWEEN now() + interval '5 seconds' AND created_at + interval '1 minute', max_attempts > 1000000), ';')
         FROM app.job WHERE key = '${page.id}' AND type <> 'notifications.mentions'`,
    );
    expect(jobs).toBe(`page_content queued {"pageId": "${page.id}"} t t`);
    const { data } = await ok<{ data: { id: string }[] }>(
      await get(`${changes}?after=${nextCursor}`),
    );
    expect(data.filter(({ id }) => id === page.id)).toEqual([]);
  });

  it("writes once per key", async () => {
    const page = await create("eins");
    const headers = { "Idempotency-Key": randomUUID() };
    const again = () => put(page.id, 1, "eins zwei", "anna", headers);
    const answers = await Promise.all([again(), again()]);
    const [first, second] = await Promise.all(
      answers.map((answer) => ok<Written>(answer)),
    );
    expect(first).toMatchObject({ revision: 2 });
    expect(second).toEqual(first);
    expect(await ok(await again())).toEqual(first);
    expect(await read(page.id)).toEqual({ text: "eins zwei\n", revision: 2 });
    await refusal(
      await put(page.id, 1, "anders", "anna", headers),
      422,
      "idempotency_key_reused",
    );
  });

  it("refuses what it cannot base or store", async () => {
    const page = await create("eins");
    const before = state();
    expect(
      (await refusal(await put(page.id, 2, "x"), 400, "invalid_request")).field,
    ).toBe("revision");
    await refusal(
      await send("PUT", contentUrl(page.id), "x"),
      400,
      "invalid_request",
    );
    await refusal(
      await put(page.id, 1, "a\n\n".repeat(5_001)),
      413,
      "page_too_large",
    );
    await refusal(
      await put(page.id, 1, `${"> ".repeat(11)}x`),
      422,
      "too_deep",
    );
    await refusal(
      await put(page.id, 1, "::unsupported[x]{#abcdefghijkl}"),
      422,
      "unknown_placeholder",
    );
    // Hidden or not there at all, the answer is the same.
    for (const id of [target.page, randomUUID()]) {
      const content = `:ref[x]{page="${id}"}`;
      const refused = [
        await put(page.id, 1, content, "ben"),
        await send("POST", pagesUrl, { title: "X", type, content }, "ben"),
      ];
      for (const response of refused) {
        const error = await refusal(response, 400, "invalid_request");
        expect(error.message.replace(id, "ID")).toBe(
          "The content points to an object that does not exist or is hidden from this account: page ID.",
        );
      }
    }
    expect(state()).toBe(before);
    await ok(await put(page.id, 1, `:ref[x]{page="${target.page}"}`));
  });
});

describe("several authors", () => {
  const TEXT = "eins zwei drei\n\nvier fünf sechs\n\nsieben acht neun\n";

  it("keeps every change that was made on the same revision", async () => {
    const page = await create(TEXT);
    const edits = [
      ["eins", "eins A"],
      ["vier", "vier B"],
      ["sieben", "sieben C"],
      ["neun", "neun\n\nD"],
    ] as const;
    const answers = await Promise.all(
      edits.map(([from, to], index) =>
        put(page.id, 1, TEXT.replace(from, to), index % 2 ? "ben" : "anna"),
      ),
    );
    const written = await Promise.all(answers.map((it) => ok<Written>(it)));
    expect(written.map(({ revision }) => revision).sort()).toEqual([
      2, 3, 4, 5,
    ]);
    const { text, revision } = await read(page.id);
    expect(revision).toBe(5);
    expect(text).toBe(
      "eins A zwei drei\n\nvier B fünf sechs\n\nsieben C acht neun\n\nD\n",
    );
    expect(
      sql(
        `SELECT string_agg(revision || ' ' || (created_by IN ('${ids.anna}', '${ids.ben}') AND created_by_token IS NOT NULL), ',' ORDER BY revision)
           FROM app.page_change WHERE page_id = '${page.id}'`,
      ),
    ).toBe("1 true,2 true,3 true,4 true,5 true");
  });

  it("joins two changes of one paragraph and names it", async () => {
    const page = await create(TEXT);
    const [first] = await blocksOf(page.id);
    const theirs = TEXT.replace("eins", "eins A");
    expect(
      await ok<Written>(await put(page.id, 1, theirs, "ben")),
    ).toMatchObject({ merged: [] });
    expect(
      await ok<Written>(await put(page.id, 1, TEXT.replace("drei", "B drei"))),
    ).toMatchObject({ revision: 3, merged: [first!.attrs!.id] });
    expect((await read(page.id)).text).toBe(
      TEXT.replace("eins zwei drei", "eins A zwei B drei"),
    );
  });

  it("does not remove what somebody else changed", async () => {
    const page = await create(TEXT);
    const last = (await blocksOf(page.id)).at(-1)!.attrs!.id;
    await ok(await put(page.id, 1, TEXT.replace("neun", "zehn"), "ben"));
    const before = state();
    const error = await refusal(
      await put(page.id, 1, "eins zwei drei\n\nvier fünf sechs\n"),
      409,
      "block_conflict",
    );
    expect(error.blocks).toEqual([last]);
    expect(state()).toBe(before);
  });

  it("loses nothing that Markdown shows only as a directive without being told", async () => {
    const page = await create(
      `eins\n\n::image[Bild]{file="${target.image}"}\n\n:::callout{kind="tip"}\nzwei\n:::\n`,
    );
    const [, image, callout] = await blocksOf(page.id);
    const losses = [
      { id: image!.attrs!.id, kind: "image" },
      { id: callout!.attrs!.id, kind: "callout" },
    ];
    const before = state();
    const error = await refusal(
      await put(page.id, 1, "eins\n\nzwei"),
      409,
      "content_would_be_lost",
    );
    expect(error.losses).toEqual(losses);
    expect(state()).toBe(before);
    const allowed = losses.map(({ id, kind }) => `${id}:${kind}`).join(",");
    const part = await refusal(
      await send("PUT", contentUrl(page.id), {
        revision: 1,
        content: "eins\n\nzwei",
        allow_loss: losses.slice(0, 1),
      }),
      409,
      "content_would_be_lost",
    );
    expect(part.losses).toEqual(losses.slice(1));
    await ok(
      await send(
        "PUT",
        `${contentUrl(page.id)}?allow_loss=${allowed}`,
        "eins\n\nzwei",
        "anna",
        { "If-Match": '"1"' },
      ),
    );
    expect((await read(page.id)).text).toBe("eins\n\nzwei\n");
  });

  it("does not block moving or renaming the page meanwhile", async () => {
    const page = await create(TEXT);
    const answers = await Promise.all([
      put(page.id, 1, TEXT.replace("eins", "A")),
      put(page.id, 1, TEXT.replace("vier", "B")),
      send("PATCH", pageUrl(page.id), { version: 1, title: "Neu" }),
      send("PUT", `${pageUrl(page.id)}/place`, {
        version: 1,
        teamspaceId: teamspace,
      }),
      put(page.id, 1, TEXT.replace("sieben", "C")),
    ]);
    const [a, b, , , c] = answers.map(({ status }) => status);
    expect([a, b, c]).toEqual([200, 200, 200]);
    // The move answers 409 when the new title, and with it another version, came first.
    expect(answers[2]!.status).toBe(200);
    expect([200, 409]).toContain(answers[3]!.status);
    expect((await read(page.id)).text).toBe(
      "A zwei drei\n\nB fünf sechs\n\nC acht neun\n",
    );
  });
});

describe("how the revisions are kept", () => {
  it("takes an older revision as base for a day after it was replaced", async () => {
    const page = await create("eins\n\nzwei");
    await ok(await put(page.id, 1, "eins A\n\nzwei"));
    await ok(await put(page.id, 2, "eins A\n\nzwei B"));
    const age = (revision: number, hours: number) =>
      sql(
        `UPDATE app.page_change SET created_at = now() - interval '${hours} hours'
          WHERE page_id = '${page.id}' AND revision = ${revision}`,
      );
    age(2, 25);
    await refusal(await put(page.id, 1, "x"), 409, "revision_expired");
    // Replaced later, however old it is itself.
    expect(await ok(await put(page.id, 2, "eins A C\n\nzwei"))).toMatchObject({
      revision: 4,
    });
    age(4, 48);
    await ok(await put(page.id, 4, "neu"));
  });

  it("sets a checkpoint after 500 changes or 256 KB and tells who listens", async () => {
    const text = "wort ".repeat(60_000).trim();
    const page = await create(text);
    const small = await create("eins");
    const head = (id: string) =>
      sql(
        `SELECT revision || ' ' || state_revision || ' ' || (SELECT string_agg(s.revision::text, ',' ORDER BY s.revision) FROM app.page_state s WHERE s.page_id = h.page_id)
           FROM app.page_head h WHERE page_id = '${id}'`,
      );
    expect(head(page.id)).toBe("1 1 0,1");
    expect(await read(page.id, "reader")).toEqual({
      text: `${text}\n`,
      revision: 1,
    });
    expect(head(small.id)).toBe("1 0 0");
    // Updates without anything in them.
    const out = psqlSession(
      "postgres",
      `LISTEN buketz_pages;
BEGIN;
UPDATE app.page_head SET revision = 499 WHERE page_id = '${small.id}';
INSERT INTO app.page_change (page_id, workspace_id, revision, yjs_update, blocks)
  SELECT '${small.id}', '${ws.own}', n, '\\x0000'::bytea, '{}'::text[] FROM generate_series(2, 499) n;
COMMIT;
SELECT 1;`,
    );
    expect(out).toContain(`"buketz_pages" with payload "${small.id} 499"`);
    await ok(await put(small.id, 499, "eins zwei"));
    expect(head(small.id)).toBe("500 500 0,500");
    await ok(await put(small.id, 1, "drei eins", "ben"));
    expect(head(small.id)).toBe("501 500 0,500");
    expect((await read(small.id, "reader")).text).toBe("drei eins zwei\n");
  });
});

describe("pages from before there were blocks", () => {
  it("show titles only to those who may see the object", async () => {
    const [asAnna, asReader] = [
      await read(legacy.mixed),
      await read(legacy.mixed, "reader"),
    ];
    expect(asAnna.revision).toBe(0);
    const secrets = [
      "Geheime Seite",
      "Geheime Aufgabe",
      "Geheimes Projekt",
      "Geheimer Teamspace",
      "geheim.png",
    ];
    for (const secret of secrets) {
      expect(asAnna.text).toContain(`[${secret}]`);
      expect(asReader.text).not.toContain(secret);
    }
    // The task in the trash and the person who does not see the page.
    expect(asAnna.text.match(/Keine Berechtigung/g)).toHaveLength(2);
    expect(asReader.text.match(/Keine Berechtigung/g)).toHaveLength(7);
    const html = await get(`${contentUrl(legacy.mixed)}?format=html`, "reader");
    const markup = await html.text();
    for (const text of [asAnna.text, asReader.text, markup]) {
      expect(text).toContain("Name ben");
      expect(text).not.toContain("Name outsider");
      expect(text).not.toContain("Gelöschte Aufgabe");
    }
    for (const secret of secrets) expect(markup).not.toContain(secret);
    expect(markup).toContain("&#x3C;script>");
    expect(markup).not.toContain("<script");

    // Sending back what the reader's page says is no change, whatever the titles were.
    expect(
      await ok(await put(legacy.mixed, 0, asReader.text, "ben")),
    ).toMatchObject({ revision: 0, blocks: [] });
    expect(
      sql(
        `SELECT revision || ' ' || coalesce(state_revision::text, 'none') FROM app.page_head WHERE page_id = '${legacy.mixed}'`,
      ),
    ).toBe("0 none");
  });

  it("become blocks with their first change and keep the text as a version", async () => {
    const id = legacy.written;
    const before = await read(id);
    expect(before).toEqual({
      text: "# Alt\n\nerster Absatz\n\nzweiter Absatz\n",
      revision: 0,
    });
    const blockIds = (await blocksOf(id)).map(({ attrs }) => attrs!.id);
    // A new title takes the text along and leaves the revision.
    expect(
      await ok(await send("PATCH", pageUrl(id), { version: 1, title: "Neu" })),
    ).toMatchObject({ version: 2, revision: 0 });
    await ok(await put(id, 0, before.text.replace("erster", "neuer")));
    expect(await read(id)).toEqual({
      text: "# Alt\n\nneuer Absatz\n\nzweiter Absatz\n",
      revision: 1,
    });
    expect((await blocksOf(id)).map(({ attrs }) => attrs!.id)).toEqual(
      blockIds,
    );
    await ok(await send("PATCH", pageUrl(id), { version: 2, title: "Neuer" }));
    expect(await read(id, "reader")).toMatchObject({ revision: 1 });
    expect(
      sql(
        `SELECT string_agg(number || ':' || coalesce(md5(content), 'none'), ',' ORDER BY number)
           || ' ' || (SELECT string_agg(revision::text, ',') FROM app.page_state WHERE page_id = '${id}')
           || ' ' || (md5(E'# Alt\\n\\nerster Absatz\\n\\nzweiter Absatz\\n') = min(md5(content)))
           FROM app.page_version WHERE page_id = '${id}'`,
      ),
    ).toMatch(/^1:(\w{32}),2:\1,3:none,4:none,5:none 0 true$/);
  });

  it("take two first changes at once", async () => {
    const answers = await Promise.all([
      put(legacy.raced, 0, "erster Satz\n\nzweiter Absatz\n"),
      put(legacy.raced, 0, "erster Absatz\n\nzweiter Satz\n", "ben"),
    ]);
    for (const answer of answers) await ok(answer);
    expect(await read(legacy.raced)).toEqual({
      text: "erster Satz\n\nzweiter Satz\n",
      revision: 2,
    });
  });
});

describe("rights", () => {
  it("hide a page from who does not see its place, and let readers only read", async () => {
    const page = await create("eins");
    await ok(await put(page.id, 1, "zwei"));
    const before = state();
    for (const format of ["markdown", "html", "json"]) {
      const url = `${contentUrl(page.id)}?format=${format}`;
      expect((await get(url, "reader")).status).toBe(200);
      for (const who of ["outsider", "stranger", elsewhere] as const) {
        await refusal(await get(url, who), 404, "not_found");
      }
    }
    // The right comes first, whatever else is wrong with the request.
    for (const [revision, content] of [
      [2, "drei"],
      [9, "drei"],
      [2, `:ref[x]{page="${target.page}"}`],
    ] as const) {
      await refusal(
        await put(page.id, revision, content, "reader"),
        403,
        "forbidden",
      );
      for (const who of ["outsider", "stranger", elsewhere] as const) {
        await refusal(
          await put(page.id, revision, content, who),
          404,
          "not_found",
        );
      }
    }
    expect(state()).toBe(before);
  });

  it("end with the next call when they are taken away", async () => {
    const page = await create("eins", "leaver");
    await ok(await put(page.id, 1, "zwei", "leaver"));
    const mine = `WHERE place_id = '${project}' AND user_id = '${ids.leaver}'`;
    sql(
      `UPDATE app.place_member SET role_id = (SELECT id FROM app.role WHERE workspace_id IS NULL AND key = 'project_viewer') ${mine}`,
    );
    await refusal(await put(page.id, 2, "drei", "leaver"), 403, "forbidden");
    expect((await read(page.id, "leaver")).text).toBe("zwei\n");
    sql(`DELETE FROM app.place_member ${mine}`);
    await refusal(await get(contentUrl(page.id), "leaver"), 404, "not_found");
    await refusal(await put(page.id, 2, "drei", "leaver"), 404, "not_found");
    expect(await read(page.id)).toEqual({ text: "zwei\n", revision: 2 });
  });

  it("hold in the database as well", async () => {
    const page = await create("eins");
    await ok(await put(page.id, 1, "zwei"));
    // A checkpoint in between: what is older is only for those who edit.
    sql(
      `WITH added AS (INSERT INTO app.page_state (page_id, workspace_id, revision, format, state)
         SELECT page_id, workspace_id, 1, 1, state FROM app.page_state WHERE page_id = '${page.id}' RETURNING page_id)
       UPDATE app.page_head h SET state_revision = 1 FROM added WHERE h.page_id = added.page_id`,
    );
    const before = state();
    const own = `WHERE page_id = '${page.id}'`;
    const sees = (table: string) =>
      `(SELECT string_agg(revision::text, ',' ORDER BY revision) FROM ${table} ${own})`;
    const change = (by: Name) =>
      `INSERT INTO page_change (page_id, workspace_id, revision, yjs_update, blocks, created_by)
VALUES ('${page.id}', '${ws.own}', 3, '\\x0000', '{}', '${ids[by]}');`;
    const writes = (n: Name) => [
      change(n),
      `INSERT INTO page_state (page_id, workspace_id, revision, format, state) VALUES ('${page.id}', '${ws.own}', 2, 1, '\\x0000');`,
      `INSERT INTO page_content (page_id, workspace_id, revision, content) VALUES ('${page.id}', '${ws.own}', 2, '{}');`,
    ];
    /** Each statement in a transaction of its own, everything in one session. */
    const as = (n: Name, statements: string[]) =>
      psqlSession(
        "buketz_app",
        statements
          .map(
            (statement) => `BEGIN;
SELECT set_config('buketz.acting_account', '${ids[n]}', true) \\g /dev/null
${statement}
COMMIT;`,
          )
          .join("\n"),
      );
    const question = `SELECT concat_ws(' ', 'sees', ${sees("page_head")}, ${sees("page_state")}, ${sees("page_change")});`;
    expect(as("ben", [question])).toBe("sees 2 0,1 1,2");
    expect(as("reader", [question])).toBe("sees 2 1 2");
    for (const n of ["outsider", "stranger"] as const) {
      expect(as(n, [question]), n).toBe("sees");
    }
    for (const n of ["reader", "outsider", "stranger"] as const) {
      const out = as(n, writes(n));
      expect(out.match(/row-level security/g), n).toHaveLength(3);
      as(n, [`UPDATE page_head SET revision = 9 ${own};`]);
    }
    // Nobody writes in the name of somebody else, and what is written stays.
    expect(as("ben", [change("anna")])).toContain("row-level security");
    as("ben", [
      `UPDATE page_change SET blocks = '{x}' ${own};`,
      `DELETE FROM page_change ${own};`,
      `UPDATE page_state SET state = '\\x01' ${own};`,
      `DELETE FROM page_state ${own};`,
      `DELETE FROM page_head ${own};`,
    ]);
    expect(state()).toBe(before);
  });
});

describe("following the content", () => {
  const changes = `/api/v1/workspaces/${ws.own}/changes`;
  const cursor = async () =>
    (await ok<{ nextCursor: string }>(await get(changes))).nextCursor;
  const entries = async (after: string, id: string) =>
    (
      await ok<{ data: { id: string; kind: string; version: number }[] }>(
        await get(`${changes}?after=${after}`),
      )
    ).data.filter((entry) => entry.id === id);
  const followed = (id: string) =>
    sql(
      `SELECT revision || ' ' || content::text FROM app.page_content WHERE page_id = '${id}'`,
    );
  const jobs = (id: string) =>
    sql(
      `SELECT coalesce(string_agg(status, ','), '') FROM app.job WHERE key = '${id}' AND status <> 'done'`,
    );
  const due = (id: string) =>
    sql(`UPDATE app.job SET run_at = now() WHERE key = '${id}'`);
  /** Lets the waiting job of the page run now. */
  async function follow(id: string) {
    due(id);
    expect(
      await waitFor(
        async () => jobs(id),
        (left) => left === "",
        30_000,
        500,
      ),
    ).toBe("");
  }

  beforeAll(() => {
    // The tests above used up much of the minute.
    sql(
      `DELETE FROM app.auth_rate_limit WHERE key LIKE '%|/api/v1' AND split_part(key, '|', 1) IN
         (SELECT id::text FROM app.api_token WHERE user_id IN (${userList}))`,
    );
  });

  it("brings page_content and one entry after several changes", async () => {
    const page = await create("eins");
    await ok(await put(page.id, 1, "zwei"));
    await ok(await put(page.id, 2, "drei", "ben"));
    const after = await cursor();
    await follow(page.id);
    expect(followed(page.id)).toMatch(/^3 .*"drei"/);
    expect(await entries(after, page.id)).toEqual([
      expect.objectContaining({ kind: "upsert", version: 1 }),
    ]);
    // Never an older revision over a newer one.
    sql(
      `UPDATE app.page_content SET revision = 99 WHERE page_id = '${page.id}'`,
    );
    await ok(await put(page.id, 3, "vier"));
    await follow(page.id);
    expect(followed(page.id)).toMatch(/^99 .*"drei"/);
  });

  it("follows also when the last writer lost the right", async () => {
    const token = createApiTokenValue();
    sql(
      `INSERT INTO app.api_token (user_id, name, token_hash, prefix) VALUES ('${ids.ben}', 'r ${run}', '${token.hash}', 'r')`,
    );
    const revoked = await create("eins");
    await ok(await put(revoked.id, 1, "zwei", { token: token.token }));
    const removed = await create("eins");
    await ok(await put(removed.id, 1, "zwei", "ben"));
    const gone = await create("eins");
    await ok(await put(gone.id, 1, "zwei", "ben"));
    // None of the jobs may run before the rights are gone.
    for (const { id } of [revoked, removed, gone]) {
      sql(
        `UPDATE app.job SET run_at = now() + interval '1 hour' WHERE key = '${id}'`,
      );
    }
    const after = await cursor();
    sql(
      `UPDATE app.api_token SET revoked_at = now() WHERE token_hash = '${token.hash}'`,
    );
    await follow(revoked.id);
    sql(
      `DELETE FROM app.place_member WHERE place_id = '${project}' AND user_id = '${ids.ben}'`,
    );
    sql(`DELETE FROM app.page WHERE id = '${gone.id}'`);
    for (const page of [removed, gone]) await follow(page.id);
    for (const { id } of [revoked, removed]) {
      expect(followed(id)).toMatch(/^2 .*"zwei"/);
      expect(await entries(after, id)).toHaveLength(1);
    }
    expect(await entries(after, gone.id)).toEqual([]);
    // No request can use the way of the worker.
    expect(
      psqlSession(
        "buketz_app",
        `BEGIN;
SELECT set_config('buketz.acting_account', '${ids.anna}', true) \\g /dev/null
SELECT app.record_page_change('${removed.id}');
COMMIT;`,
      ),
    ).toContain("only the worker");
    // Neither does the setting of the worker open the page to an account.
    const seen = (account: string) =>
      psqlSession(
        "buketz_app",
        `BEGIN;
SELECT set_config('buketz.acting_account', '${account}', true) \\g /dev/null
SELECT set_config('buketz.followed_page', '${removed.id}', true) \\g /dev/null
SELECT 'pages ' || count(*) FROM app.page WHERE id = '${removed.id}';
ROLLBACK;`,
      );
    expect(seen(ids.ben)).toContain("pages 0");
    expect(seen("")).toContain("pages 1");
  });

  it("follows after the worker was killed", async () => {
    let page: Page;
    let after: string;
    await killWorker();
    try {
      page = await create("eins");
      await ok(await put(page.id, 1, "zwei"));
      after = await cursor();
      expect(followed(page.id)).toBe("");
      due(page.id);
    } finally {
      await startWorker();
    }
    await follow(page.id);
    expect(followed(page.id)).toMatch(/^2 .*"zwei"/);
    expect(await entries(after, page.id)).toHaveLength(1);
  });

  it("deletes only what a version covers and no base needs", async () => {
    const page = await create("eins");
    const own = `WHERE page_id = '${page.id}'`;
    // Updates without anything in them, the next write then sets a checkpoint.
    sql(
      `UPDATE app.page_head SET revision = 499 ${own};
INSERT INTO app.page_change (page_id, workspace_id, revision, yjs_update, blocks)
  SELECT '${page.id}', '${ws.own}', n, '\\x0000'::bytea, '{}'::text[] FROM generate_series(2, 499) n`,
    );
    await ok(await put(page.id, 499, "eins zwei"));
    await ok(await put(page.id, 500, "eins zwei drei"));
    await ok(await put(page.id, 501, "eins zwei drei vier"));
    const kept = () =>
      sql(
        `SELECT (SELECT count(*) || ' ' || min(revision) FROM app.page_change ${own})
           || ' ' || (SELECT string_agg(revision::text, ',' ORDER BY revision) FROM app.page_state ${own})`,
      );
    const age = (through: number) =>
      sql(
        `UPDATE app.page_change SET created_at = now() - interval '48 hours' ${own} AND revision <= ${through}`,
      );
    const cover = (revision: number) =>
      sql(`UPDATE app.page_head SET covered_revision = ${revision} ${own}`);
    const clean = () => sql("SELECT app.delete_covered_page_history(10000)");
    const all = "502 1 0,500";

    age(499);
    cover(502);
    clean();
    expect(kept()).toBe(all);
    age(501);
    sql(`UPDATE app.page_head SET covered_revision = NULL ${own}`);
    clean();
    expect(kept()).toBe(all);
    cover(499);
    clean();
    expect(kept()).toBe(all);

    cover(502);
    const id = sql(
      "INSERT INTO app.job (type) VALUES ('page_history.cleanup') RETURNING id",
    ).split("\n")[0];
    await waitFor(
      async () => sql(`SELECT status FROM app.job WHERE id = ${id}`),
      (status) => status === "done",
      30_000,
      500,
    );
    expect(kept()).toBe("2 501 500");
    await refusal(await put(page.id, 500, "x"), 409, "revision_expired");
    await ok(await put(page.id, 501, "null eins zwei drei"));
    expect((await read(page.id)).text).toBe("null eins zwei drei vier\n");
  });
});
