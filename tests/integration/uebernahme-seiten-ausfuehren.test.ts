import { createHash, randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createApiTokenValue } from "@/lib/tokens/token";
import { zip } from "@/reader/test-files";
import {
  baseUrl,
  compose,
  filesScanned,
  psql,
  psqlConnection,
  psqlSession,
  waitFor,
} from "./stack";

// Executing imports of Markdown collections with the worker of the stack: pages, files and links,
// a second import, overwriting and the comparison with the source. The way up to the preview is
// tested in uebernahme-seiten.test.ts.
const run = randomBytes(4).toString("hex");
const names = [
  "manager", // manages the project
  "editor", // edits the project and the teamspace
  "colleague", // edits the project
  "reader", // reads the project and the teamspace
  "member", // member of the workspace without a place
  "outsider", // edits a project of another workspace
] as const;
type Name = (typeof names)[number];
const byName = <T>(make: (n: Name) => T) =>
  Object.fromEntries(names.map((n) => [n, make(n)])) as Record<Name, T>;
const ids = byName(() => randomUUID());
const tokens = byName(() => ({ id: randomUUID(), ...createApiTokenValue() }));
const ws = { own: randomUUID(), other: randomUUID() };
const project = randomUUID();
const taskProject = randomUUID(); // the editor and the manager see it, the reader does not
const foreignProject = randomUUID();
const teamspace = randomUUID();
const labels = { concept: randomUUID(), guide: randomUUID() };
const userList = names.map((n) => `'${ids[n]}'`).join(",");
const sql = (text: string) => psql("postgres", text);
const session = (text: string) => {
  const out = psqlSession("postgres", text);
  expect(out).not.toContain("ERROR");
};
const sha256 = (content: string | Buffer) =>
  createHash("sha256").update(content).digest("hex");
/** Must appear in no log and in no stored answer. */
const SECRET = `Vertraulich ${run}`;

const send = (
  method: "GET" | "POST" | "PATCH" | "DELETE" | "PUT",
  url: string,
  who: Name = "editor",
  body?: object | Buffer | string,
  headers: Record<string, string> = {},
) =>
  fetch(new URL(`/api/v1${url}`, baseUrl), {
    method,
    headers: {
      Authorization: `Bearer ${tokens[who].token}`,
      ...(method === "GET" ? {} : { "Idempotency-Key": randomUUID() }),
      ...headers,
    },
    body:
      body === undefined || typeof body === "string"
        ? body
        : Buffer.isBuffer(body)
          ? new Uint8Array(body)
          : JSON.stringify(body),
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
const against = (version: number) => ({ "If-Match": `"${version}"` });

type Ref = { id: string; version: number };
type Import = Ref & {
  status: string;
  errorCode: string | null;
  expiresAt: string | null;
  uploaded: { files: number };
  summary: Record<string, unknown> | null;
  execution: Record<string, number> | null;
  reconciliation: Record<string, Record<string, number>> | null;
};
type Item = {
  number: number;
  kind: string;
  path: string;
  outcome: string | null;
  objectId: string | null;
  blockedBy: string | null;
  isUnfilled: boolean;
  changedInBuketz: boolean | null;
};
type Result = {
  number: number;
  kind: string;
  path: string;
  result: string | null;
  objectId: string | null;
  problems: { code: string; field: string | null }[];
  outcome: string | null;
  changes: { field: string }[] | null;
  openLinks: { text: string; reason: string }[] | null;
};
type Page = { id: string; version: number; revision: number };
type Contents = Record<string, string | Buffer>;
type Listed<T> = { data: T[] };

const path = (id: string) => `/page-imports/${id}`;
const get = async (id: string, who?: Name): Promise<Import> =>
  ok(await send("GET", path(id), who));
const settled = async (id: string, who?: Name) => {
  await waitFor(
    async () => sql(`SELECT status FROM app.page_import WHERE id = '${id}'`),
    (status) => !["reading", "previewing", "executing"].includes(status),
    90_000,
    200,
  );
  return get(id, who);
};
const request = (
  of: Ref,
  step: "reading" | "preview" | "execution",
  who?: Name,
  body?: object,
) => send("POST", `${path(of.id)}/${step}`, who, body, against(of.version));

/** Uploads the collection and waits for its preview. */
async function prepare(
  source: string,
  contents: Contents,
  {
    who = "editor",
    place = `projects/${project}`,
    mapping,
  }: { who?: Name; place?: string; mapping?: object } = {},
): Promise<Import> {
  const own = await ok<Import>(
    await send("POST", `/${place}/page-imports`, who, { source }),
    201,
  );
  await ok(
    await send("POST", `${path(own.id)}/archive`, who, zip(contents)),
    201,
  );
  await ok(await request(own, "reading", who));
  let read = await settled(own.id, who);
  expect(read).toMatchObject({ status: "read", errorCode: null });
  if (mapping) {
    read = await ok(
      await send("PATCH", `${path(own.id)}/mapping`, who, {
        version: read.version,
        ...mapping,
      }),
    );
  }
  await ok(await request(read, "preview", who));
  const previewed = await settled(own.id, who);
  expect(previewed).toMatchObject({ status: "previewed", execution: null });
  return previewed;
}
async function execute(
  of: Ref,
  who?: Name,
  overwrite?: "different" | number[],
): Promise<Import> {
  const requested = await ok<Import>(
    await request(of, "execution", who, overwrite && { overwrite }),
  );
  expect(requested).toMatchObject({ status: "executing", errorCode: null });
  const done = await settled(of.id, who);
  expect(done).toMatchObject({
    status: "executed",
    errorCode: null,
    expiresAt: null,
    uploaded: { files: 0 },
    execution: { remaining: 0 },
  });
  return done;
}
const previewOf = async (id: string, who?: Name) =>
  new Map(
    (
      await ok<Listed<Item>>(
        await send(
          "GET",
          `${path(id)}/preview?limit=100&fields=number,kind,path,outcome,objectId,blockedBy,isUnfilled,changedInBuketz`,
          who,
        ),
      )
    ).data.map((item) => [item.path, item]),
  );
const resultsOf = async (id: string, who?: Name, query = "") =>
  new Map(
    (
      await ok<Listed<Result>>(
        await send(
          "GET",
          `${path(id)}/execution?limit=100&fields=number,kind,path,result,objectId,problems,outcome,changes,openLinks${query}`,
          who,
        ),
      )
    ).data.map((item) => [`${item.kind}:${item.path}`, item]),
  );
/** What became of an entry, with its problems and what still differs. */
const short = ({ result, outcome, problems, changes }: Result) => [
  result,
  outcome,
  ...problems.map(({ code, field }) => (field ? `${code} ${field}` : code)),
  ...(changes ?? []).map(({ field }) => `differs ${field}`),
];

const getPage = async (id: string) =>
  ok<Page>(await send("GET", `/pages/${id}`));
const contentOf = async (id: string, who?: Name) => {
  const response = await send("GET", `/pages/${id}/content`, who);
  const text = await response.text();
  expect(response.status, text).toBe(200);
  return text;
};
const write = async (id: string, content: string, who: Name = "colleague") => {
  const { revision } = await getPage(id);
  const response = await send("PUT", `/pages/${id}/content`, who, content, {
    "Content-Type": "text/markdown",
    ...against(revision),
  });
  expect(response.status, await response.text()).toBe(200);
};
const objectOf = (source: string, of: string, kind = "page") =>
  sql(
    `SELECT COALESCE(page_id, file_id) FROM app.page_import_origin
      WHERE source = '${source}' AND kind = '${kind}' AND path = '${of}'`,
  );
/** Pages, files and their versions that a source has made. */
const madeBy = (source: string) =>
  sql(
    `SELECT count(DISTINCT o.page_id) || ' ' || count(DISTINCT o.file_id) || ' ' || count(v.number)
       FROM app.page_import_origin o LEFT JOIN app.file_version v ON v.file_id = o.file_id
      WHERE o.source = '${source}'`,
  );
const allObjects = () =>
  sql(
    `SELECT (SELECT count(*) FROM app.page WHERE workspace_id = '${ws.own}')
       || ' ' || (SELECT count(*) FROM app.file WHERE workspace_id = '${ws.own}')`,
  );
const isStored = (key: string) =>
  compose([
    "exec",
    "-T",
    "app",
    "sh",
    "-c",
    `[ -f /data/files/${key} ] && echo yes || echo no`,
  ]).trim() === "yes";
const setRole = (who: Name, key: string) =>
  sql(
    `UPDATE app.place_member SET role_id = (SELECT id FROM app.role WHERE workspace_id IS NULL AND key = '${key}')
      WHERE place_id = '${project}' AND user_id = '${ids[who]}'`,
  );
/** Adds the job that a request for the execution adds. */
const addJob = (of: Ref, who: Name) =>
  sql(
    `INSERT INTO app.job (type, payload) VALUES ('page-imports.run', '${JSON.stringify(
      {
        actor: { accountId: ids[who], tokenId: tokens[who].id },
        importId: of.id,
        version: of.version,
      },
    )}')`,
  );
/** Runs statements of the runtime role as the account, or for no account at all. */
const acting = (who: Name | null, statements: string) =>
  psqlSession(
    "buketz_app",
    `BEGIN;
SELECT set_config('buketz.acting_account', '${who ? ids[who] : ""}', true) \\g /dev/null
${statements}
COMMIT;`,
  );
/** Holds the locks of a statement until it is released. */
async function hold(statement: string) {
  const proc = psqlConnection("postgres");
  let out = "";
  proc.stdout!.setEncoding("utf8").on("data", (chunk) => (out += chunk));
  proc.stdin!.write(`BEGIN;\n${statement};\n\\echo held\n`);
  await waitFor(
    async () => out,
    (text) => text.includes("held"),
    30_000,
    50,
  );
  expect(out).not.toContain("ERROR");
  return async () => {
    const closed = once(proc, "close");
    proc.stdin!.end();
    await closed;
  };
}
/** The process of the worker that waits for a lock with such a statement. */
const waiting = (statement: string) =>
  waitFor(
    async () =>
      sql(
        `SELECT pid FROM pg_stat_activity
          WHERE usename = 'buketz_app' AND wait_event_type = 'Lock' AND query LIKE '%${statement}%'`,
      ),
    Boolean,
    60_000,
    100,
  );

beforeAll(() => {
  const role = (key: string) =>
    `(SELECT id FROM app.role WHERE workspace_id IS NULL AND key = '${key}')`;
  const inProject = (id: string, workspace: string, n: Name, key: string) =>
    `('${id}', '${workspace}', '${ids[n]}', ${role(key)})`;
  session(`INSERT INTO app.auth_user (id, name, email, email_verified) VALUES
  ${names.map((n) => `('${ids[n]}', '${n}', '${n}-seitenlauf-${run}@buketz.test', true)`).join(",")};
INSERT INTO app.workspace (id, name) VALUES ('${ws.own}', 'Seitenlauf 1 ${run}'), ('${ws.other}', 'Seitenlauf 2 ${run}');
INSERT INTO app.workspace_member (workspace_id, user_id, role_id) VALUES
  ${names
    .map(
      (n) =>
        `('${n === "outsider" ? ws.other : ws.own}', '${ids[n]}', ${role("member")})`,
    )
    .join(",")};
INSERT INTO app.label (id, workspace_id, name, position, color) VALUES
  ('${labels.concept}', '${ws.own}', 'Konzept', 2, 'gray'), ('${labels.guide}', '${ws.own}', 'Anleitung', 3, 'gray');
INSERT INTO app.project (id, workspace_id, name) VALUES
  ('${project}', '${ws.own}', 'P'), ('${taskProject}', '${ws.own}', 'Q'), ('${foreignProject}', '${ws.other}', 'F');
INSERT INTO app.project_member (project_id, workspace_id, user_id, role_id) VALUES
  ${[
    inProject(project, ws.own, "manager", "project_manager"),
    inProject(project, ws.own, "editor", "project_editor"),
    inProject(project, ws.own, "colleague", "project_editor"),
    inProject(project, ws.own, "reader", "project_viewer"),
    inProject(taskProject, ws.own, "editor", "project_viewer"),
    inProject(taskProject, ws.own, "manager", "project_viewer"),
    inProject(foreignProject, ws.other, "outsider", "project_editor"),
  ].join(",")};
BEGIN;
INSERT INTO app.teamspace (id, workspace_id, name) VALUES ('${teamspace}', '${ws.own}', 'T');
INSERT INTO app.place_member (place_id, workspace_id, kind, user_id, role_id) VALUES
  ('${teamspace}', '${ws.own}', 'teamspace', '${ids.editor}', ${role("project_editor")}),
  ('${teamspace}', '${ws.own}', 'teamspace', '${ids.reader}', ${role("project_viewer")});
COMMIT;
INSERT INTO app.api_token (id, user_id, name, token_hash, prefix, read_only) VALUES
  ${names
    .map(
      (n) =>
        `('${tokens[n].id}', '${ids[n]}', 'seitenlauf ${run}', '${tokens[n].hash}', '${tokens[n].displayPrefix}', false)`,
    )
    .join(",")};`);
});

const forgetRequests = () =>
  sql(
    `DELETE FROM app.auth_rate_limit WHERE key LIKE '%|/api/v1' AND split_part(key, '|', 1) IN
  (SELECT id::text FROM app.api_token WHERE user_id IN (${userList}))`,
  );
beforeEach(() => {
  forgetRequests();
});

afterAll(async () => {
  forgetRequests();
  session(`DELETE FROM app.job WHERE type = 'page-imports.run' AND payload->'actor'->>'accountId' IN (${userList});
DELETE FROM app.workspace WHERE id IN ('${ws.own}', '${ws.other}');
DELETE FROM app.auth_user WHERE id IN (${userList});
UPDATE app.file_removal SET due_at = now();`);
  // Leaves no content behind for the tests that count the storage.
  psql("buketz_app", "INSERT INTO job (type) VALUES ('files.cleanup')");
  await waitFor(
    async () => sql("SELECT count(*) FROM app.file_removal"),
    (count) => count === "0",
    30_000,
    500,
  );
});

const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
  "base64",
);
/** A task that came from an issue, in the project that not everybody sees. */
function taskFromIssue(number: number, title: string): string {
  const id = randomUUID();
  session(`WITH assigned AS (
  INSERT INTO app.task_project (task_id, project_id, workspace_id) VALUES ('${id}', '${taskProject}', '${ws.own}') RETURNING task_id)
INSERT INTO app.task (id, workspace_id, title, status_id)
  SELECT task_id, '${ws.own}', '${title}', (SELECT id FROM app.task_status WHERE workspace_id = '${ws.own}' LIMIT 1) FROM assigned;
INSERT INTO app.task_origin (workspace_id, project_id, source, origin_id, task_id)
  VALUES ('${ws.own}', '${taskProject}', 'github:acme/app', 'issue-${number}', '${id}');`);
  return id;
}

it("ends with its reason when the workspace takes no more contents, and goes on once there is room", async () => {
  const archive = zip({ "a.md": "# Titel", "bild.png": PNG });
  const own = await ok<Import>(
    await send("POST", `/projects/${project}/page-imports`, "editor", {
      source: `Voll ${run}`,
    }),
    201,
  );
  sql(
    `INSERT INTO app.workspace_storage_limit (workspace_id, max_bytes)
       SELECT '${ws.own}', COALESCE(sum(bytes), 0) + ${archive.length} FROM app.workspace_storage_change WHERE workspace_id = '${ws.own}'`,
  );
  try {
    const url = `${path(own.id)}/archive`;
    await refusal(
      await send("POST", url, "editor", Buffer.concat([archive, PNG])),
      507,
      "storage_limit_reached",
    );
    await ok(await send("POST", url, "editor", archive), 201);
    // The archive just fits, what is in it does not.
    await ok(await request(own, "reading"));
    expect(await settled(own.id)).toMatchObject({
      status: "failed",
      errorCode: "storage_limit_reached",
    });
    expect(
      sql(
        `SELECT (SELECT count(*) FROM app.file_upload WHERE workspace_id = '${ws.own}')
          || ' ' || (SELECT count(*) FROM app.page_import_content WHERE import_id = '${own.id}')`,
      ),
    ).toBe("0 1");
  } finally {
    sql(
      `DELETE FROM app.workspace_storage_limit WHERE workspace_id = '${ws.own}'`,
    );
  }
  await ok(await request(await get(own.id), "reading"));
  expect(await settled(own.id)).toMatchObject({
    status: "read",
    errorCode: null,
  });
});

describe("a collection as pages", () => {
  const source = `Wiki ${run}`;
  const collection: Contents = {
    "README.md": `# Start\n\n[[Ziel]], [Aufgabe](https://github.com/Acme/App/issues/11) und [[doppelt]]\n`,
    "a/README.md": `---\ntype: Konzept\nowner: ${SECRET}\n---\n# Ordner A\n\n![Bild](img/x.png)\n`,
    "a/b/c/Ziel.md": "Zurück zu [A](../../README.md)\n\n![](../../img/x.png)\n",
    "a/b/doppelt.md": "Text",
    "a/doppelt.md": "# Doppelt",
    "a/img/x.png": PNG,
  };
  let task: string;
  let own: Import;
  const at = (of: string, kind?: string) => objectOf(source, of, kind);

  it("comes with its tree, its files and its links", async () => {
    task = taskFromIssue(11, `Aufgabe ${SECRET}`);
    const previewed = await prepare(source, collection, {
      mapping: { keepOriginals: true, defaultType: labels.guide },
    });
    const key = sql(
      `SELECT storage_key FROM app.page_import_content WHERE import_id = '${previewed.id}' AND path = 'a/img/x.png'`,
    );
    const pages = Number(allObjects().split(" ")[0]);
    own = await execute(previewed);
    expect(own.execution).toMatchObject({
      total: 13,
      created: 13,
      rejected: 0,
      problems: 0,
    });
    // The ambiguous link is the only one that did not arrive.
    expect(own.reconciliation).toEqual({
      pages: { source: 7, buketz: 7, different: 0, missing: 0, trashed: 0 },
      files: { source: 6, buketz: 6, different: 0, missing: 0, trashed: 0 },
      subpages: { source: 5, buketz: 5 },
      links: { source: 6, buketz: 5 },
      absent: { pages: 0, files: 0, trashed: 0 },
    });
    expect(Number(allObjects().split(" ")[0])).toBe(pages + 7);

    const tree = JSON.parse(
      sql(`SELECT json_agg(json_build_array(p.title, u.title, t.name) ORDER BY u.title COLLATE "C" NULLS FIRST, p.position)
             FROM app.page p JOIN app.page_import_origin o ON o.page_id = p.id
             JOIN app.page_label x ON x.page_id = p.id JOIN app.label t ON t.id = x.label_id
             LEFT JOIN app.page u ON u.id = p.parent_id WHERE o.source = '${source}'`),
    );
    expect(tree).toEqual([
      ["Start", null, "Anleitung"],
      ["Ordner A", null, "Konzept"],
      ["b", "Ordner A", "Anleitung"],
      ["Doppelt", "Ordner A", "Anleitung"],
      ["c", "b", "Anleitung"],
      ["doppelt", "b", "Anleitung"],
      ["Ziel", "c", "Anleitung"],
    ]);

    const start = await contentOf(at("README.md"));
    expect(start).toContain(`{page="${at("a/b/c/Ziel.md")}"}`);
    expect(start).toContain(`{task="${task}"}`);
    expect(start).toContain("\\[\\[doppelt\\]\\]");
    // Both pages show the one file.
    const file = at("a/img/x.png", "file");
    for (const page of ["a", "a/b/c/Ziel.md"]) {
      expect(await contentOf(at(page))).toContain(`file="${file}"`);
    }
    expect(await contentOf(at("a"))).toMatch(/^:+details\[Frontmatter\]/);
    expect(await contentOf(at("a/b"))).toBe("");
    // The content of the upload became that of the file, without a copy.
    expect(
      sql(
        `SELECT storage_key || ' ' || sha256 || ' ' || content_type FROM app.file_version WHERE file_id = '${file}'`,
      ),
    ).toBe(`${key} ${sha256(PNG)} image/png`);
    expect(
      sql(`SELECT count(*) FROM app.file_removal WHERE storage_key = '${key}'`),
    ).toBe("0");
    expect(isStored(key)).toBe(true);
    expect(
      sql(
        `SELECT name FROM app.file WHERE id = '${at("a/b/doppelt.md", "original")}'`,
      ),
    ).toBe("doppelt.md");
  });

  it("goes through the virus scan and shows itself to others afterwards", async () => {
    await filesScanned(ws.own);
    const download = await send(
      "GET",
      `/files/${at("a/img/x.png", "file")}/content`,
      "reader",
    );
    expect(download.status).toBe(200);
    expect(sha256(Buffer.from(await download.arrayBuffer()))).toBe(sha256(PNG));
  });

  it("names nothing of the source in logs, jobs and stored answers", () => {
    expect(
      compose(["logs", "--no-color", "worker", "reader", "app"]),
    ).not.toContain(SECRET);
    expect(
      sql(`SELECT count(*) FROM app.job WHERE payload::text LIKE '%${run}%'`),
    ).toBe("0");
    expect(
      sql(
        `SELECT count(*) FROM app.idempotency_key WHERE account_id = '${ids.editor}' AND response_body LIKE '%${run}%'`,
      ),
    ).toBe("0");
  });

  it("lists what became of each entry, with the links that stayed", async () => {
    const results = await resultsOf(own.id);
    expect(results.size).toBe(13);
    expect(results.get("page:README.md")).toMatchObject({
      result: "created",
      outcome: "complete",
      objectId: at("README.md"),
      problems: [],
      changes: [],
      openLinks: [{ text: "[[doppelt]]", reason: "ambiguous" }],
    });
    expect([
      ...(await resultsOf(own.id, "editor", "&finding=links")).keys(),
    ]).toEqual(["page:README.md"]);
    expect(await resultsOf(own.id, "editor", "&outcome=missing")).toEqual(
      new Map(),
    );
    const one = await ok<Listed<Result> & { nextCursor: string | null }>(
      await send("GET", `${path(own.id)}/execution?limit=1&kind=file`),
    );
    expect(one).toMatchObject({
      data: [{ path: "a/img/x.png" }],
      nextCursor: null,
    });
  });

  it("takes no other mapping, preview or execution, because the upload is gone", async () => {
    const messages = new Set<string>();
    for (const response of [
      await send("PATCH", `${path(own.id)}/mapping`, "editor", {
        version: own.version,
        keepOriginals: false,
      }),
      await request(own, "preview"),
      await request(own, "execution"),
    ]) {
      messages.add((await refusal(response, 409, "conflict")).message);
    }
    expect(messages.size).toBe(1);
    expect(await get(own.id)).toMatchObject({
      status: "executed",
      version: own.version,
    });
  });

  it("makes nothing twice when it is imported again", async () => {
    const before = [madeBy(source), allObjects()];
    const state = () =>
      sql(`SELECT md5(string_agg(concat_ws(' ', p.id, p.version, h.revision, p.position, p.parent_id), ',' ORDER BY p.id))
             FROM app.page p JOIN app.page_head h ON h.page_id = p.id WHERE p.place_id = '${project}'`);
    const pages = state();
    // The decisions of the first import are still there.
    const again = await prepare(source, collection);
    expect(again.summary).toMatchObject({
      pages: { new: 0, same: 7, different: 0 },
      files: { new: 0, same: 6, different: 0 },
    });
    const done = await execute(again);
    expect(done.execution).toMatchObject({ unchanged: 13, problems: 0 });
    expect(done.reconciliation).toEqual(own.reconciliation);
    expect([madeBy(source), allObjects()]).toEqual(before);
    expect(state()).toBe(pages);
  });
});

describe("importing again after changes", () => {
  const source = `Nachzug ${run}`;
  const first: Contents = {
    "quelle.md": "# Quelle\n\nalt",
    "hier.md": "# Hier\n\nText",
    "titel.md": "# Titel\n\nText",
    "verweis.md": "# Verweis\n\n[[ziel]]",
    "ziel.md": "# Ziel",
    "weg.md": "# Weg",
    "leer/unten.md": "# Unten",
    "bild.png": PNG,
    "fort.txt": "Fort",
  };
  const second: Contents = {
    ...first,
    "quelle.md": "# Quelle\n\nneu und [[dazu]]",
    "verweis.md": "# Verweis neu\n\n[[ziel]]",
    "bild.png": Buffer.concat([PNG, Buffer.from("x")]),
    "dazu.md": "# Dazu",
  };
  delete second["weg.md"];
  delete second["fort.txt"];
  const at = (of: string, kind?: string) => objectOf(source, of, kind);
  const file = () =>
    sql(
      `SELECT concat(count(*), ' ', max(sha256) FILTER (WHERE number = 2)) FROM app.file_version WHERE file_id = '${at("bild.png", "file")}'`,
    );
  let previewed: Import;

  it("keeps what differs, and creates what is new, for whoever edits", async () => {
    await execute(await prepare(source, first, { who: "manager" }), "manager");
    // Until then only the manager knows of the files.
    await filesScanned(ws.own);
    await write(at("hier.md"), "Text von hier");
    // Nobody but Buketz says anything about the page of a folder without a README.
    await write(at("leer"), "Übersicht");
    const target = await getPage(at("ziel.md"));
    const removed = await send(
      "DELETE",
      `/pages/${target.id}`,
      "colleague",
      undefined,
      against(target.version),
    );
    expect(removed.ok).toBe(true);

    const own = await prepare(source, second);
    const { number } = (await previewOf(own.id)).get("quelle.md")!;
    for (const overwrite of ["different", [number]]) {
      await refusal(
        await request(own, "execution", "editor", { overwrite }),
        403,
        "forbidden",
      );
    }
    const done = await execute(own);
    const results = await resultsOf(own.id);
    const of = (key: string) => short(results.get(key)!);
    expect(of("page:quelle.md")).toEqual([
      "unchanged",
      "different",
      "differs content",
    ]);
    expect(of("page:hier.md")).toEqual([
      "unchanged",
      "different",
      "differs content",
    ]);
    expect(of("page:leer")).toEqual(["unchanged", "complete"]);
    expect(of("page:ziel.md")).toEqual(["trashed", "trashed"]);
    expect(of("page:dazu.md")).toEqual(["created", "complete"]);
    expect(of("file:bild.png")).toEqual([
      "unchanged",
      "different",
      "differs content",
    ]);
    expect(await contentOf(at("quelle.md"))).toBe("alt\n");
    expect(file()).toBe("1");

    expect(done.reconciliation).toMatchObject({
      pages: { source: 8, buketz: 7, different: 3, missing: 0, trashed: 1 },
      files: { source: 1, buketz: 1, different: 1 },
      absent: { pages: 1, files: 1, trashed: 0 },
    });
    const absent = await ok<Listed<{ path: string; objectId: string }>>(
      await send("GET", `${path(own.id)}/absent-entries`),
    );
    expect(absent.data.map(({ path }) => path).sort()).toEqual([
      "fort.txt",
      "weg.md",
    ]);
    expect(absent.data.map(({ objectId }) => objectId).sort()).toEqual(
      [at("weg.md"), at("fort.txt", "file")].sort(),
    );
  });

  it("overwrites for a manager, and keeps what was there as a version", async () => {
    // As if the page had been changed just now by hand: no version holds that yet.
    session(`INSERT INTO app.watch (account_id, page_id, state) VALUES ('${ids.colleague}', '${at("hier.md")}', 'watching');
DELETE FROM app.page_version WHERE page_id = '${at("hier.md")}' AND revision = 2;
UPDATE app.page_head SET covered_revision = 1 WHERE page_id = '${at("hier.md")}';`);
    previewed = await prepare(source, second, { who: "manager" });
    const items = await previewOf(previewed.id, "manager");
    expect(items.get("hier.md")).toMatchObject({
      outcome: "different",
      changedInBuketz: true,
    });
    const same = items.get("dazu.md")!;
    expect(same.outcome).toBe("same");
    for (const [number, message] of [
      [same.number, "not different"],
      [9999, "no page or file"],
    ] as const) {
      const error = await refusal(
        await request(previewed, "execution", "manager", {
          overwrite: [items.get("hier.md")!.number, number],
        }),
        400,
        "invalid_request",
      );
      expect(error.field).toBe("overwrite.1");
      expect(error.message).toContain(message);
    }
    const done = await execute(previewed, "manager", "different");
    expect(done.execution).toMatchObject({ overwritten: 4, problems: 0 });
    expect(done.reconciliation).toMatchObject({
      pages: { source: 8, buketz: 7, different: 0, trashed: 1 },
      files: { different: 0 },
    });
    expect(await contentOf(at("quelle.md"))).toContain(
      `{page="${at("dazu.md")}"}`,
    );
    expect(await contentOf(at("hier.md"))).toBe("Text\n");
    expect(await contentOf(at("leer"))).toBe("Übersicht\n");
    // Its target lies in the trash: the text stays and is told.
    expect(await contentOf(at("verweis.md"))).toContain("\\[\\[ziel\\]\\]");
    expect(
      (await resultsOf(previewed.id, "manager")).get("page:verweis.md"),
    ).toMatchObject({
      result: "overwritten",
      openLinks: [{ text: "[[ziel]]", reason: "trashed" }],
    });
    expect(file()).toBe(`2 ${sha256(second["bild.png"]!)}`);

    const versions = await ok<Listed<{ number: number; title: string }>>(
      await send(
        "GET",
        `/pages/${at("hier.md")}/versions?limit=100`,
        "manager",
      ),
    );
    const contents = await Promise.all(
      versions.data.map(async ({ number }) =>
        (
          await send(
            "GET",
            `/pages/${at("hier.md")}/versions/${number}/content`,
            "manager",
          )
        ).text(),
      ),
    );
    expect(contents).toContain("Text von hier\n");
  });

  it("tells nobody who watches", async () => {
    const page = at("hier.md");
    await waitFor(
      async () =>
        sql(
          `SELECT c.revision = h.revision FROM app.page_content c JOIN app.page_head h USING (page_id) WHERE page_id = '${page}'`,
        ),
      (follows) => follows === "t",
      90_000,
      500,
    );
    expect(
      sql(
        `SELECT count(*) FROM app.job WHERE type = 'notifications.deliver' AND payload->>'pageId' = '${page}'`,
      ),
    ).toBe("0");
    expect(
      sql(
        `SELECT count(*) FROM app.page_notified n JOIN app.page_head h USING (page_id) WHERE page_id = '${page}' AND n.revision = h.revision`,
      ),
    ).toBe("1");
    expect(
      sql(
        `SELECT count(*) FROM app.notification WHERE page_id = '${page}' AND actor_id = '${ids.manager}'`,
      ),
    ).toBe("0");
  });

  it("leaves what somebody changed after the preview", async () => {
    const third: Contents = {
      ...second,
      "quelle.md": "# Quelle\n\nnoch neuer",
      "titel.md": "# Titel drei\n\nText",
    };
    const own = await prepare(source, third, { who: "manager" });
    const quelle = at("quelle.md");
    const edited = `${await contentOf(quelle)}\ndazwischen\n`;
    await write(quelle, edited);
    const done = await execute(own, "manager", "different");
    expect(done.execution).toMatchObject({ overwritten: 1, problems: 1 });
    const results = await resultsOf(own.id, "manager", "&finding=problems");
    expect([...results.values()].map(short)).toEqual([
      ["unchanged", "different", "conflict", "differs content"],
    ]);
    expect(await contentOf(quelle)).toBe(edited);
    expect(
      sql(`SELECT title FROM app.page WHERE id = '${at("titel.md")}'`),
    ).toBe("Titel drei");
  });

  it.each(["locked", "restricted"])("leaves a %s page as it is", async (by) => {
    const own = await prepare(
      source,
      { ...second, "quelle.md": `# Quelle anders\n\n${by}` },
      { who: "manager" },
    );
    const page = at("quelle.md");
    const state = () =>
      sql(
        `SELECT p.title, p.version, h.revision FROM app.page p JOIN app.page_head h ON h.page_id = p.id WHERE p.id = '${page}'`,
      );
    const before = state();
    const lock = async (protection: string) =>
      void (await ok(
        await send("PUT", `/pages/${page}/protection`, "manager", {
          protection,
        }),
      ));
    // Whoever manages the place does so without being on the list.
    const restriction = async (call: string) =>
      session(`BEGIN;
SELECT set_config('buketz.acting_account', '${ids.manager}', true);
SELECT ${call};
COMMIT;`);
    const [protect, free] =
      by === "locked"
        ? [() => lock("locked"), () => lock("none")]
        : [
            () =>
              restriction(`app.restrict_page('${page}', false, '{}', '{}')`),
            () => restriction(`app.unrestrict_page('${page}')`),
          ];
    await protect();
    try {
      const { number } = (await previewOf(own.id, "manager")).get("quelle.md")!;
      await execute(own, "manager", [number]);
      const result = (await resultsOf(own.id, "manager")).get(
        "page:quelle.md",
      )!;
      expect(short(result).slice(0, 3)).toEqual(["unchanged", "different", by]);
      expect(state()).toBe(before);
    } finally {
      await free();
    }
  });

  it("goes on with what is new when the permission to overwrite is gone", async () => {
    const own = await prepare(
      source,
      { ...second, "hier.md": "# Hier\n\nanders", "zuletzt.md": "# Zuletzt" },
      { who: "manager" },
    );
    const release = await hold(
      `SELECT pg_advisory_xact_lock(hashtextextended('page_import:${project}:${source}', 0))`,
    );
    try {
      await ok(
        await request(own, "execution", "manager", { overwrite: "different" }),
      );
      expect(await waiting("pg_advisory_xact_lock")).not.toBe("");
      // A place keeps a manager.
      setRole("colleague", "project_manager");
      setRole("manager", "project_editor");
    } finally {
      await release();
    }
    try {
      expect(await settled(own.id, "manager")).toMatchObject({
        status: "executed",
      });
      const results = await resultsOf(own.id, "manager");
      expect(short(results.get("page:hier.md")!)).toEqual([
        "unchanged",
        "different",
        "forbidden",
        "differs content",
      ]);
      expect(short(results.get("page:zuletzt.md")!)).toEqual([
        "created",
        "complete",
      ]);
    } finally {
      setRole("manager", "project_manager");
      setRole("colleague", "project_editor");
    }
  });

  it("moves pages back to where the source has them, but none below itself", async () => {
    const tree = `Umbau ${run}`;
    const contents = {
      "a/README.md": "# A",
      "a/b.md": "# B",
      // Beside it, or the folder would be the one around everything.
      "c.md": "# C",
    };
    await execute(await prepare(tree, contents, { who: "manager" }), "manager");
    const [a, b] = [objectOf(tree, "a"), objectOf(tree, "a/b.md")];
    const move = async (id: string, parentId: string | null) =>
      ok(
        await send("PUT", `/pages/${id}/position`, "colleague", {
          version: (await getPage(id)).version,
          parentId,
        }),
      );
    const parents = () =>
      sql(
        `SELECT string_agg(COALESCE(parent_id::text, '-'), ' ' ORDER BY id = '${b}') FROM app.page WHERE id IN ('${a}', '${b}')`,
      );
    await move(b, null);
    await move(a, b);
    const only = await prepare(tree, contents, { who: "manager" });
    const { number } = (await previewOf(only.id, "manager")).get("a/b.md")!;
    await execute(only, "manager", [number]);
    expect(
      short((await resultsOf(only.id, "manager")).get("page:a/b.md")!),
    ).toEqual(["overwritten", "different", "cycle parent", "differs parent"]);
    expect(parents()).toBe(`${b} -`);
    const both = await prepare(tree, contents, { who: "manager" });
    const done = await execute(both, "manager", "different");
    expect(done.reconciliation).toMatchObject({
      pages: { different: 0 },
      subpages: { source: 1, buketz: 1 },
    });
    expect(parents()).toBe(`- ${a}`);
  });
});

describe("an interrupted execution", () => {
  it("goes on where it stopped, without anything twice or left out", async () => {
    const source = `Abbruch ${run}`;
    const name = (n: number) => `s${String(n).padStart(2, "0")}.md`;
    // One transaction takes 25 pages, and the one after them has another type.
    const contents: Contents = Object.fromEntries(
      Array.from({ length: 30 }, (_, n) => [
        name(n),
        `---\ntype: ${n < 25 ? "Konzept" : "Anleitung"}\n---\n# Seite ${n}\n\n[[${name((n + 1) % 30).slice(0, -3)}]] ![](x.png)\n`,
      ]),
    );
    contents["x.png"] = PNG;
    const own = await prepare(source, contents);
    const release = await hold(
      `SELECT 1 FROM app.label WHERE id = '${labels.guide}' FOR UPDATE`,
    );
    let requested: Import;
    try {
      requested = await ok<Import>(await request(own, "execution"));
      const pid = await waiting("INSERT INTO page");
      // As if the worker had died in the middle of the second transaction.
      sql(`SELECT pg_cancel_backend(${pid})`);
      await waitFor(
        async () =>
          sql(
            `SELECT count(*) FROM pg_stat_activity WHERE pid = ${pid} AND wait_event_type = 'Lock'`,
          ),
        (count) => count === "0",
        10_000,
        100,
      );
      expect((await get(own.id)).execution).toMatchObject({
        total: 31,
        created: 25,
        remaining: 31,
      });
      expect(madeBy(source)).toBe("25 0 0");
    } finally {
      await release();
    }
    // Delivered twice on top.
    addJob(requested, "editor");
    const done = await settled(own.id);
    expect(done).toMatchObject({
      status: "executed",
      execution: { created: 31, remaining: 0, problems: 0 },
      reconciliation: {
        pages: { source: 30, buketz: 30, different: 0 },
        links: { source: 60, buketz: 60 },
      },
    });
    expect(madeBy(source)).toBe("30 1 1");
    expect(
      sql(
        `SELECT count(*) || ' ' || max(h.revision) FROM app.page p JOIN app.page_head h ON h.page_id = p.id
          WHERE p.place_id = '${project}' AND p.title LIKE 'Seite %'`,
      ),
    ).toBe("30 1");
  });

  it("stops while the place is archived, and goes on afterwards", async () => {
    const source = `Archiv ${run}`;
    const own = await prepare(source, { "a.md": "# A" });
    const archive = (at: string) =>
      sql(`UPDATE app.project SET archived_at = ${at} WHERE id = '${project}'`);
    try {
      archive("now()");
      await refusal(await request(own, "execution"), 409, "conflict");
      archive("NULL");
      const release = await hold(
        `SELECT pg_advisory_xact_lock(hashtextextended('page_import:${project}:${source}', 0))`,
      );
      try {
        await ok(await request(own, "execution"));
        await waiting("pg_advisory_xact_lock");
        archive("now()");
      } finally {
        await release();
      }
      const stopped = await settled(own.id);
      expect(stopped).toMatchObject({
        status: "failed",
        errorCode: "place_archived",
        execution: { created: 0, remaining: 1 },
      });
      archive("NULL");
      await refusal(
        await request(stopped, "execution", "manager"),
        404,
        "not_found",
      );
      await refusal(await request(stopped, "preview"), 409, "conflict");
      expect((await execute(stopped)).execution).toMatchObject({ created: 1 });
    } finally {
      archive("NULL");
    }
  });

  it("leaves empty pages, which the next import of any editor fills", async () => {
    const source = `Leer ${run}`;
    const contents = { "a.md": "# A\n\nText", "b.md": "# B\n\nText" };
    const own = await prepare(source, contents);
    // What was uploaded is not there any more when the contents are written.
    session(
      `DELETE FROM app.page_import_content WHERE import_id = '${own.id}' AND path LIKE '%.md';`,
    );
    await execute(own);
    expect([...(await resultsOf(own.id)).values()].map(short)).toEqual(
      [1, 2].map(() => [
        "created",
        "different",
        "content_missing content",
        "differs content",
      ]),
    );
    // Somebody has begun to write on one of them.
    await write(objectOf(source, "b.md"), "von hier");
    const next = await prepare(source, contents, { who: "colleague" });
    expect(next.summary).toMatchObject({
      pages: { different: 2 },
      unfilled: 1,
      changedInBuketz: 1,
    });
    await execute(next, "colleague");
    const results = await resultsOf(next.id, "colleague");
    expect(short(results.get("page:a.md")!)).toEqual(["filled", "complete"]);
    expect(short(results.get("page:b.md")!)).toEqual([
      "unchanged",
      "different",
      "differs content",
    ]);
    expect(await contentOf(objectOf(source, "a.md"))).toBe("Text\n");
    expect(await contentOf(objectOf(source, "b.md"))).toBe("von hier\n");
  });
});

describe("rights", () => {
  it("are not granted by a link, in a teamspace neither", async () => {
    const source = `Teamspace ${run}`;
    const title = `Verborgen ${run}`;
    const task = taskFromIssue(12, title);
    const own = await prepare(
      source,
      {
        "a/README.md":
          "# A\n\n[Aufgabe](https://github.com/acme/app/issues/12) ![](x.png)",
        "a/x.png": PNG,
        "b.md": "# B",
      },
      { place: `teamspaces/${teamspace}` },
    );
    expect((await execute(own)).reconciliation).toMatchObject({
      pages: { source: 2, buketz: 2 },
      files: { source: 1, buketz: 1 },
      links: { source: 2, buketz: 2 },
    });
    const page = objectOf(source, "a");
    expect(
      sql(
        `SELECT f.teamspace_id || ' ' || p.place_id FROM app.file f, app.page p
          WHERE f.id = '${objectOf(source, "a/x.png", "file")}' AND p.id = '${page}'`,
      ),
    ).toBe(`${teamspace} ${teamspace}`);
    expect(await contentOf(page)).toContain(title);
    const read = await contentOf(page, "reader");
    expect(read).toContain(`{task="${task}"}`);
    expect(read).not.toContain(title);
    await refusal(
      await send("GET", `/tasks/${task}`, "reader"),
      404,
      "not_found",
    );
  });

  it("tell nothing of a file that only somebody else may know of", async () => {
    const source = `Gesperrt ${run}`;
    const virus =
      "X5O!P%@AP[4\\PZX54(P^)7CC)7}$" +
      "EICAR-STANDARD-ANTIVIRUS-TEST-FILE!$H+H*";
    const contents = {
      "a.md": "# A\n\n[Datei](fund.txt)",
      "fund.txt": virus,
    };
    // The archive itself is never scanned, only what becomes a file.
    await execute(await prepare(source, contents));
    await filesScanned(ws.own);
    const file = objectOf(source, "fund.txt", "file");
    const own = await prepare(
      source,
      { ...contents, "b.md": "# B\n\n[Datei](fund.txt)" },
      { who: "colleague" },
    );
    expect(
      (await previewOf(own.id, "colleague")).get("fund.txt"),
    ).toMatchObject({
      outcome: "invalid",
      blockedBy: "unavailable",
      objectId: null,
    });
    const done = await execute(own, "colleague");
    const results = await resultsOf(own.id, "colleague");
    expect(short(results.get("file:fund.txt")!)).toEqual([
      "rejected",
      "missing",
      "unavailable",
    ]);
    expect(short(results.get("page:a.md")!)).toEqual(["unchanged", "complete"]);
    expect(short(results.get("page:b.md")!)).toEqual(["created", "complete"]);
    expect(await contentOf(objectOf(source, "b.md"), "colleague")).toContain(
      "(fund.txt)",
    );
    expect(JSON.stringify([done, ...results.values()])).not.toContain(file);
    expect(madeBy(source)).toBe("2 1 1");
  });

  it("hold in the functions of the database", async () => {
    const source = `Funktionen ${run}`;
    await execute(await prepare(source, { "a.md": "# A\n\nText" }));
    const page = objectOf(source, "a.md");
    const taken = (who: Name | null) =>
      acting(
        who,
        `SELECT app.page_origin_is_taken('${project}', '${source}', 'page', 'a.md');`,
      );
    sql(
      `INSERT INTO app.watch (account_id, page_id, state) VALUES ('${ids.reader}', '${page}', 'watching')`,
    );
    const mute = (who: Name | null) => {
      sql(`DELETE FROM app.page_notified WHERE page_id = '${page}'`);
      acting(
        who,
        `SELECT set_config('buketz.webhooks', 'off', true);
SELECT app.mute_page_content('${page}');`,
      );
      return sql(
        `SELECT count(*) FROM app.page_notified WHERE page_id = '${page}'`,
      );
    };
    // The job that follows the page would write the entry as well.
    await waitFor(
      async () =>
        sql(
          `SELECT count(*) FROM app.job WHERE type = 'page_content' AND key = '${page}' AND status IN ('queued', 'running')`,
        ),
      (count) => count === "0",
      90_000,
      500,
    );
    for (const who of ["editor", "colleague"] as const) {
      expect(taken(who), who).toBe("t");
      expect(mute(who), who).toBe("1");
    }
    for (const who of ["reader", "member", "outsider", null] as const) {
      expect(taken(who), `${who}`).toBe("f");
      expect(mute(who), `${who}`).toBe("0");
    }
  });
});
