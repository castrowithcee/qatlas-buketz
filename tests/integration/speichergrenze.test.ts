import { randomBytes, randomUUID } from "node:crypto";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { listAccountEvents } from "@/lib/accounts/administration";
import { createStorageKey } from "@/lib/storage";
import { createApiTokenValue } from "@/lib/tokens/token";
import { listStorageLimits, setStorageLimit } from "@/lib/workspaces";
import {
  baseUrl,
  compose,
  filesScanned,
  psql,
  psqlConnection,
  psqlSession,
  waitFor,
} from "./stack";

// The limit of what a workspace stores: every way that stores something, what goes on beyond the limit, and that the
// sum that is kept up stays the one that a full count gives. Uploads go through the API of the stack. Who sets a
// limit runs against the runtime role through psql-db.ts. The check of the session in front of that is that of the
// whole administration, the database checks the instance admin once more.
vi.mock("@/lib/db", async () => import("./psql-db"));
vi.mock("@/lib/auth/server", () => ({}));
vi.mock("@/lib/auth/access", () => ({
  checkInstanceAdmin: (headers: Headers) => ({
    ok: true,
    session: { user: { id: headers.get("x-account") } },
  }),
}));

const run = randomBytes(4).toString("hex");
const names = [
  "owner", // of the workspace, with a second factor
  "member", // edits its places
  "outsider", // owner of another workspace, with a second factor
  "boss", // instance admin with a second factor
  "half", // instance admin without one
] as const;
type Name = (typeof names)[number];
const byName = <T>(make: () => T) =>
  Object.fromEntries(names.map((n) => [n, make()])) as Record<Name, T>;
const ids = byName(() => randomUUID());
const tokens = byName(() => ({ id: randomUUID(), ...createApiTokenValue() }));
const ws = { own: randomUUID(), other: randomUUID() };
const project = randomUUID();
const teamspace = randomUUID();
const base = randomUUID();
const task = randomUUID();
const userList = names.map((n) => `'${ids[n]}'`).join(",");
let area: string;
let table: string;
let entry: string;

const sql = (text: string) => psql("postgres", text);
const admin = (text: string) => {
  const out = psqlSession("postgres", text);
  expect(out, text).not.toMatch(/ERROR|FATAL/);
  return out;
};
/** Statements of the runtime role for an account, without any effect. */
const acting = (who: Name | null, statement: string, token = "") =>
  psqlSession(
    "buketz_app",
    `BEGIN;
SELECT set_config('buketz.acting_account', '${who ? ids[who] : ""}', true), set_config('buketz.acting_token', '${token}', true) \\g /dev/null
${statement};
ROLLBACK;`,
  );

const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
  "base64",
);
type Body = object | string | Uint8Array | ReadableStream<Uint8Array>;
const isRaw = (body: Body | undefined) =>
  typeof body === "string" ||
  body instanceof Uint8Array ||
  body instanceof ReadableStream;
const call = (
  method: "GET" | "POST" | "PUT" | "PATCH",
  path: string,
  body?: Body,
  headers: Record<string, string> = {},
  who: Name = "member",
) =>
  fetch(new URL(`/api/v1/${path}`, baseUrl), {
    method,
    headers: {
      Authorization: `Bearer ${tokens[who].token}`,
      ...(method !== "GET" && { "Idempotency-Key": randomUUID() }),
      ...(body && !isRaw(body) && { "Content-Type": "application/json" }),
      ...headers,
    },
    body: isRaw(body) ? body : body && JSON.stringify(body),
    ...(body instanceof ReadableStream && { duplex: "half" }),
  } as RequestInit);
async function ok<T = Stored>(answer: Promise<Response>, status = 200) {
  const response = await answer;
  const body = await response.json();
  expect(response.status, JSON.stringify(body)).toBe(status);
  return body as T;
}
type Stored = { id: string; version: number };
const upload = (content: Body, name = "Datei.txt") =>
  call("POST", `projects/${project}/files?name=${name}`, content);
/** Nothing is told but that there is a limit and who can help. */
async function refused(answer: Promise<Response>) {
  const response = await answer;
  const { error } = (await response.json()) as {
    error: { code: string; message: string; next: string };
  };
  expect(`${response.status} ${error.code}`).toBe("507 storage_limit_reached");
  expect(error).toEqual({
    code: error.code,
    message: expect.any(String),
    next: expect.stringContaining("instance admin"),
  });
  expect(JSON.stringify(error)).not.toMatch(/\d|personal/i);
}
const upTo = (bytes: number) => "x".repeat(bytes);

/** What the limit goes by. */
const counted = (workspace = ws.own) =>
  Number(
    sql(
      `SELECT COALESCE(sum(bytes), 0) FROM app.workspace_storage_change WHERE workspace_id = '${workspace}'`,
    ),
  );
const full = (workspace = ws.own) =>
  Number(
    sql(`SELECT COALESCE(sum(bytes), 0) FROM app.stored_bytes('${workspace}')`),
  );
/** Both, once they are the same. */
function same(): number {
  const sum = counted();
  expect(sum).toBe(full());
  return sum;
}
const setLimit = (bytes: number | null, workspace = ws.own) =>
  admin(
    `INSERT INTO app.workspace_storage_limit (workspace_id, max_bytes, version) VALUES ('${workspace}', ${bytes}, 1)
  ON CONFLICT (workspace_id) DO UPDATE SET max_bytes = excluded.max_bytes, version = app.workspace_storage_limit.version + 1;`,
  );
/** Leaves this much room. */
const leave = (bytes: number) => setLimit(same() + bytes);
/** Everything that a refusal must leave alone. */
const state = () => ({
  rows: sql(
    `SELECT (SELECT count(*) FROM app.file WHERE workspace_id = '${ws.own}')
        || ' ' || (SELECT count(*) FROM app.file_version WHERE workspace_id = '${ws.own}')
        || ' ' || (SELECT count(*) FROM app.file_upload WHERE workspace_id = '${ws.own}')
        || ' ' || (SELECT count(*) FROM app.page_import_content WHERE workspace_id = '${ws.own}')
        || ' ' || (SELECT count(*) FROM app.base_import_content WHERE workspace_id = '${ws.own}')
        || ' ' || (SELECT count(*) FROM app.symbol_image i JOIN app.symbol s ON s.id = i.symbol_id
                    WHERE s.workspace_id = '${ws.own}')`,
  ),
  contents: Number(
    compose([
      ...["exec", "-T", "app", "sh", "-c"],
      "find /data/files -type f | wc -l",
    ]),
  ),
});
/** The worker may meanwhile delete what other tests have left in the storage. */
const expectUnchanged = (before: ReturnType<typeof state>) => {
  const now = state();
  expect(now.rows).toBe(before.rows);
  expect(now.contents).toBeLessThanOrEqual(before.contents);
};
/** A file of these sizes without contents in the storage. at: SQL for the id of the place. */
const rows = (
  column: string,
  at: string,
  sizes: number[],
  { workspace = ws.own, id = randomUUID() } = {},
) => `INSERT INTO app.file (id, workspace_id, ${column}, name, version)
  VALUES ('${id}', '${workspace}', ${at}, 'Datei.bin', ${sizes.length});
INSERT INTO app.file_version (file_id, workspace_id, number, name, content_type, size, sha256, storage_key, scan_state, scanned_at)
  VALUES ${sizes.map((size, i) => `('${id}', '${workspace}', ${i + 1}, 'Datei.bin', 'application/octet-stream', ${size}, repeat('0', 64), '${createStorageKey()}', 'clean', now())`).join(",")};`;
const newFile = (...file: Parameters<typeof rows>) =>
  admin(`BEGIN;\n${rows(...file)}\nCOMMIT;`);

beforeAll(async () => {
  const role = (key: string) =>
    `(SELECT id FROM app.role WHERE workspace_id IS NULL AND key = '${key}')`;
  const confirmed: Name[] = ["owner", "outsider", "boss"];
  area =
    admin(`INSERT INTO app.auth_user (id, name, email, email_verified, two_factor_enabled) VALUES
  ${names.map((n) => `('${ids[n]}', '${n}', '${n}-grenze-${run}@buketz.test', true, ${confirmed.includes(n)})`).join(",")};
INSERT INTO app.auth_two_factor (secret, backup_codes, user_id, verified) VALUES
  ${confirmed.map((n) => `('s', 'b', '${ids[n]}', true)`).join(",")};
INSERT INTO app.instance_admin (user_id) VALUES ('${ids.boss}'), ('${ids.half}');
INSERT INTO app.api_token (id, user_id, name, token_hash, prefix) VALUES
  ${names.map((n) => `('${tokens[n].id}', '${ids[n]}', 'Agent', '${tokens[n].hash}', '${tokens[n].displayPrefix}')`).join(",")};
INSERT INTO app.workspace (id, name) VALUES ('${ws.own}', 'Grenze 1 ${run}'), ('${ws.other}', 'Grenze 2 ${run}');
INSERT INTO app.workspace_member (workspace_id, user_id, role_id) VALUES
  ('${ws.own}', '${ids.owner}', ${role("owner")}), ('${ws.own}', '${ids.member}', ${role("member")}),
  ('${ws.other}', '${ids.outsider}', ${role("owner")});
INSERT INTO app.project (id, workspace_id, name) VALUES ('${project}', '${ws.own}', 'P');
INSERT INTO app.teamspace (id, workspace_id, name) VALUES ('${teamspace}', '${ws.own}', 'T');
INSERT INTO app.base (id, workspace_id, name) VALUES ('${base}', '${ws.own}', 'B');
INSERT INTO app.place_member (place_id, workspace_id, kind, user_id, role_id) VALUES
  ${Object.entries({ project, teamspace, base })
    .map(
      ([kind, id]) =>
        `('${id}', '${ws.own}', '${kind}', '${ids.member}', ${role("project_manager")})`,
    )
    .join(",")};
BEGIN;
INSERT INTO app.task (id, workspace_id, title, status_id)
  SELECT '${task}', '${ws.own}', 'A', id FROM app.task_status WHERE workspace_id = '${ws.own}' AND category = 'open' LIMIT 1;
INSERT INTO app.task_project (task_id, project_id, workspace_id) VALUES ('${task}', '${project}', '${ws.own}');
COMMIT;
BEGIN;
SELECT set_config('buketz.acting_account', '${ids.member}', true), set_config('buketz.acting_token', '', true) \\g /dev/null
SELECT app.open_personal('${ws.own}') \\g /dev/null
COMMIT;
SELECT id FROM app.personal WHERE owner_id = '${ids.member}' AND workspace_id = '${ws.own}';`);
  table = (
    await ok(call("POST", `bases/${base}/tables`, { name: "Tabelle" }), 201)
  ).id;
  entry = (
    await ok(
      call("POST", `bases/${base}/tables/${table}/entries`, { values: {} }),
      201,
    )
  ).id;
});

// More requests than one token may send in the time the tests take.
beforeEach(() => {
  setLimit(null);
  sql(
    "DELETE FROM app.auth_rate_limit WHERE key LIKE '%|/api/v1' AND count > 60",
  );
});

afterAll(() => {
  admin(`DELETE FROM app.auth_rate_limit WHERE key LIKE '%|/api/v1' AND split_part(key, '|', 1) IN
  (SELECT id::text FROM app.api_token WHERE user_id IN (${userList}));
DELETE FROM app.account_event WHERE actor_id = '${ids.boss}';
DELETE FROM app.workspace WHERE id IN ('${ws.own}', '${ws.other}');
DELETE FROM app.auth_user WHERE id IN (${userList});
UPDATE app.file_removal SET due_at = now();
INSERT INTO app.job (type) VALUES ('files.cleanup');`);
  expect(counted() + counted(ws.other)).toBe(0);
});

describe("everything that counts as stored", () => {
  /** The tables whose size app.stored_bytes takes. */
  const counts = () => {
    const source = sql(
      "SELECT prosrc FROM pg_proc WHERE oid = 'app.stored_bytes(uuid)'::regprocedure",
    );
    const tables = [...source.matchAll(/\b(?:FROM|JOIN) app\.(\w+) (\w+)\b/g)]
      .filter(([, , alias]) => new RegExp(`\\b${alias}\\.size\\b`).test(source))
      .map(([, name]) => name!);
    return [...new Set(tables)];
  };

  it("goes through app.add_storage, when it comes and when it goes", () => {
    const tables = counts();
    expect(tables).toEqual(
      expect.arrayContaining([
        "file_version",
        "page_import_content",
        "base_import_content",
        "symbol_image",
      ]),
    );
    // 4 and 8 stand for INSERT and DELETE in tgtype.
    const kept = sql(
      `SELECT c.relname FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid JOIN pg_proc p ON p.oid = t.tgfoid
        WHERE NOT t.tgisinternal AND t.tgenabled = 'O' AND c.relnamespace = 'app'::regnamespace
          AND p.prosrc ~ 'app\\.add_storage\\('
        GROUP BY c.relname HAVING bit_or(t.tgtype) & 12 = 12`,
    ).split("\n");
    expect(
      tables.filter((name) => !kept.includes(name)),
      "Counted in app.stored_bytes, but no trigger on it calls app.add_storage",
    ).toEqual([]);
  });

  it("is every table with contents, or there is a reason", () => {
    const WITHOUT: Record<string, string> = {
      file_upload: "has not arrived yet",
      file_removal: "about to be deleted, and of no workspace any more",
      personal_export: "gone after a few days, and never of the team",
    };
    const holding = sql(
      `SELECT c.relname FROM pg_class c
        WHERE c.relnamespace = 'app'::regnamespace AND c.relkind = 'r'
          AND (SELECT bool_or(a.attname = 'storage_key')
                   OR bool_or(a.attname = 'size') AND bool_or(a.attname = 'content' AND a.atttypid = 'bytea'::regtype)
                 FROM pg_attribute a WHERE a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped)`,
    ).split("\n");
    const known = [...counts(), ...Object.keys(WITHOUT)];
    expect(
      holding.filter((name) => !known.includes(name)),
      "Add it to app.stored_bytes and give it a trigger that calls app.add_storage, or name the reason here",
    ).toEqual([]);
  });
});

describe("the limit", () => {
  it("takes what just fits and nothing beyond, whatever the length says", async () => {
    leave(10);
    const before = state();
    await refused(upload(upTo(11)));
    // Without a length it only shows at the end.
    await refused(
      upload(
        new ReadableStream({
          start(controller) {
            controller.enqueue(new TextEncoder().encode(upTo(11)));
            controller.close();
          },
        }),
      ),
    );
    expectUnchanged(before);
    await ok(upload(upTo(9)), 201);
    await refused(upload(upTo(2)));
    await ok(upload(upTo(1)), 201);
    await refused(upload(upTo(1)));
    same();
  });

  it("lets the same request through once there is room", async () => {
    leave(0);
    const key = { "Idempotency-Key": randomUUID() };
    const send = () =>
      call("POST", `projects/${project}/files?name=a.txt`, upTo(5), key);
    await refused(send());
    leave(5);
    const file = await ok(send(), 201);
    expect((await ok(send(), 201)).id).toBe(file.id);
    same();
  });

  it("holds nobody up, and at most what is just running gets beyond it", async () => {
    leave(10);
    const other = psqlConnection("postgres");
    let out = "";
    other.stdout!.setEncoding("utf8").on("data", (part) => (out += part));
    other.stdin!.write(
      `BEGIN;\n${rows("project_id", `'${project}'`, [8])}\n\\echo held\n`,
    );
    await waitFor(
      async () => out,
      (text) => text.includes("held"),
      30_000,
      50,
    );
    // It would wait for the other transaction until the test is over.
    await ok(upload(upTo(8)), 201);
    other.stdin!.end("COMMIT;\n");
    await new Promise((resolve) => other.once("exit", resolve));
    expect(out).not.toContain("ERROR");
    await refused(upload(upTo(1)));
    same();

    leave(20);
    const answers = await Promise.all(
      Array.from({ length: 6 }, (_, i) => upload(upTo(9), `${i}.txt`)),
    );
    const statuses = answers.map(({ status }) => status);
    expect(statuses.filter((status) => status === 201).length).toBeGreaterThan(
      1,
    );
    for (const status of statuses) expect([201, 507]).toContain(status);
    same();
  });

  it("counts for its workspace alone", async () => {
    setLimit(1, ws.other);
    await ok(upload(upTo(5)), 201);
    setLimit(null, ws.other);
  });

  it("ends every way that stores something, and leaves nothing of it", async () => {
    const old = await ok(upload("eins", "Alt.txt"), 201);
    await filesScanned(ws.own);
    await ok(
      call("POST", `files/${old.id}/versions`, "zwei", { "If-Match": "1" }),
      201,
    );
    await filesScanned(ws.own);
    const pages = await ok(
      call("POST", `projects/${project}/page-imports`, { source: run }),
      201,
    );
    const entries = await ok(
      call("POST", `bases/${base}/imports`, { format: "buketz-base" }),
      201,
    );
    /** The current one, which every version released meanwhile raises. */
    const version = () => ({
      "If-Match": sql(`SELECT version FROM app.file WHERE id = '${old.id}'`),
    });
    const target = { projectId: project };
    const ways: [string, () => Promise<Response>][] = [
      ["project", () => upload("neu")],
      [
        "teamspace",
        () => call("POST", `teamspaces/${teamspace}/files?name=a.txt`, "neu"),
      ],
      ["base", () => call("POST", `bases/${base}/files?name=a.txt`, "neu")],
      [
        "personal area",
        () => call("POST", `personal-areas/${area}/files?name=a.txt`, "neu"),
      ],
      [
        "task",
        () =>
          call(
            "POST",
            `tasks/${task}/projects/${project}/attachments?name=a.txt`,
            "neu",
          ),
      ],
      [
        "entry",
        () =>
          call(
            "POST",
            `bases/${base}/tables/${table}/entries/${entry}/files?name=a.txt`,
            "neu",
          ),
      ],
      [
        "version",
        () => call("POST", `files/${old.id}/versions`, "drei", version()),
      ],
      [
        "earlier version",
        () =>
          call(
            "POST",
            `files/${old.id}/versions/1/restore`,
            undefined,
            version(),
          ),
      ],
      [
        "copy",
        () => call("POST", "files/copy", { files: [old.id], ...target }),
      ],
      [
        "symbol",
        () =>
          call("PUT", `projects/${project}/symbol/image`, PNG, {
            "If-Match": "0",
          }),
      ],
      [
        "import of pages",
        () =>
          call("POST", `page-imports/${pages.id}/files?path=a.md`, "# Titel"),
      ],
      [
        "import into a base",
        () => call("POST", `base-imports/${entries.id}/content`, "{}"),
      ],
    ];
    leave(0);
    const before = state();
    for (const [way, send] of ways) {
      await refused(send()).catch((error: Error) => {
        throw new Error(`${way}: ${error.message}`);
      });
    }
    expectUnchanged(before);

    // The same without a limit.
    setLimit(null);
    for (const [way, send] of ways) {
      const response = await send();
      expect([200, 201], `${way}: ${await response.text()}`).toContain(
        response.status,
      );
      await filesScanned(ws.own);
    }
    same();
  });
});

describe("beyond the limit", () => {
  it("everything there stays usable, and only deleting for good makes room", async () => {
    const file = await ok(upload(upTo(50), "Voll.txt"), 201);
    await filesScanned(ws.own);
    const sum = same();
    // Far below what is stored, which deletes nothing.
    setLimit(1);
    expect(same()).toBe(sum);
    const content = await call("GET", `files/${file.id}/content`);
    expect(await content.text()).toBe(upTo(50));
    await ok(
      call("POST", `projects/${project}/tasks`, { title: "Text geht" }),
      201,
    );
    await ok(
      call("POST", "files/move", { files: [file.id], teamspaceId: teamspace }),
    );
    await ok(call("POST", "files/delete", { files: [file.id] }));
    expect(same()).toBe(sum);
    await ok(call("POST", "files/restore", { files: [file.id] }));
    await ok(call("POST", "files/delete", { files: [file.id] }));
    setLimit(sum);
    await refused(upload(upTo(1)));

    admin(`DELETE FROM app.file WHERE id = '${file.id}';`);
    expect(same()).toBe(sum - 50);
    await refused(upload(upTo(51)));
    await ok(upload(upTo(50)), 201);
    expect(same()).toBe(sum);
  });
});

describe("the sum that is kept up", () => {
  it("is that of a full count, whatever goes and however", () => {
    const [other, page, wiki] = [randomUUID(), randomUUID(), randomUUID()];
    const symbol = (column: string, id: string) =>
      `INSERT INTO app.symbol (workspace_id, ${column}) VALUES ('${ws.own}', '${id}');
INSERT INTO app.symbol_image (id, symbol_id, content_type, size, sha256, content, scan_state)
  VALUES (gen_random_uuid(), '${id}', 'image/png', 9, repeat('0', 64), decode(repeat('00', 9), 'hex'), 'pending');`;
    const before = same();
    admin(`INSERT INTO app.project (id, workspace_id, name) VALUES ('${other}', '${ws.own}', 'Weg');
BEGIN;
WITH added AS (
  INSERT INTO app.page (id, workspace_id, place_id, position, title, type_id)
    SELECT p.id, '${ws.own}', '${other}', p.position, 'Seite', t.id
      FROM (VALUES ('${page}'::uuid, 1), ('${wiki}'::uuid, 2)) p (id, position),
           (SELECT id FROM app.page_type WHERE workspace_id = '${ws.own}' ORDER BY position LIMIT 1) t
  RETURNING id, workspace_id, title, type_id)
INSERT INTO app.page_version (page_id, workspace_id, number, title, type_id, content)
  SELECT id, workspace_id, 1, title, type_id, '' FROM added;
COMMIT;
${symbol("page_id", page)}
${symbol("page_id", wiki)}
${symbol("project_id", other)}`);
    newFile("project_id", `'${other}'`, [100, 200]);
    newFile("personal_id", `'${area}'`, [1000]);
    expect(same()).toBe(before + 1327);
    // The scan discards one.
    admin(
      `UPDATE app.symbol_image SET scan_state = 'blocked', threat = 'Fund', content = NULL WHERE symbol_id = '${wiki}';`,
    );
    expect(same()).toBe(before + 1318);
    admin(`DELETE FROM app.page WHERE id = '${page}';`);
    expect(same()).toBe(before + 1309);
    admin(
      `DELETE FROM app.file_version v USING app.file f WHERE f.id = v.file_id AND f.place_id = '${other}' AND v.number = 1;`,
    );
    expect(same()).toBe(before + 1209);
    admin(`DELETE FROM app.project WHERE id = '${other}';`);
    expect(same()).toBe(before + 1000);
  });

  it("counts a content that an import hands over once, at the limit too", () => {
    const [page, entries] = [randomUUID(), randomUUID()];
    const [first, second] = [createStorageKey(), createStorageKey()];
    admin(`INSERT INTO app.page_import (id, workspace_id, place_id, created_by, source, expires_at)
  VALUES ('${page}', '${ws.own}', '${project}', '${ids.member}', 'x', now() + interval '1 day');
INSERT INTO app.base_import (id, workspace_id, base_id, created_by, format, expires_at)
  VALUES ('${entries}', '${ws.own}', '${base}', '${ids.member}', 'buketz-base', now() + interval '1 day');
INSERT INTO app.page_import_content (storage_key, import_id, workspace_id, path, size, sha256)
  VALUES ('${first}', '${page}', '${ws.own}', 'a', 70, repeat('0', 64));
INSERT INTO app.base_import_content (storage_key, import_id, workspace_id, size, sha256)
  VALUES ('${second}', '${entries}', '${ws.own}', 30, repeat('0', 64));`);
    const sum = same();
    leave(0);
    for (const [kind, key, size] of [
      ["page", first, 70],
      ["base", second, 30],
    ] as const) {
      const id = randomUUID();
      admin(`BEGIN;
INSERT INTO app.file (id, workspace_id, project_id, name, version) VALUES ('${id}', '${ws.own}', '${project}', 'a', 1);
INSERT INTO app.file_version (file_id, workspace_id, number, name, content_type, size, sha256, storage_key, scan_state, scanned_at)
  VALUES ('${id}', '${ws.own}', 1, 'a', 'text/plain', ${size}, repeat('0', 64), '${key}', 'clean', now());
DELETE FROM app.${kind}_import_content WHERE storage_key = '${key}';
COMMIT;`);
      expect(same()).toBe(sum);
    }
    admin(`DELETE FROM app.page_import WHERE id = '${page}';
DELETE FROM app.base_import WHERE id = '${entries}';`);
    expect(same()).toBe(sum);
  });

  it("is joined by the worker, which makes up for a difference", () => {
    const settle = () =>
      admin(
        `SELECT app.settle_workspace_storage('${ws.own}');
SELECT count(*) FROM app.workspace_storage_change WHERE workspace_id = '${ws.own}';`,
      );
    newFile("project_id", `'${project}'`, [3]);
    newFile("project_id", `'${project}'`, [4]);
    const sum = same();
    expect(settle()).toBe("f\n1");
    expect(same()).toBe(sum);
    admin(
      `INSERT INTO app.workspace_storage_change (workspace_id, bytes) VALUES ('${ws.own}', -5);`,
    );
    expect(settle()).toBe("t\n1");
    expect(same()).toBe(sum);
  });

  it("goes with its workspace", () => {
    const gone = randomUUID();
    const place = randomUUID();
    admin(`INSERT INTO app.workspace (id, name) VALUES ('${gone}', 'Weg ${run}');
INSERT INTO app.project (id, workspace_id, name) VALUES ('${place}', '${gone}', 'P');`);
    newFile("project_id", `'${place}'`, [10], { workspace: gone });
    setLimit(5, gone);
    expect(counted(gone)).toBe(10);
    expect(full(gone)).toBe(10);
    admin(`DELETE FROM app.workspace WHERE id = '${gone}';`);
    expect(
      sql(
        `SELECT (SELECT count(*) FROM app.workspace_storage_change WHERE workspace_id = '${gone}')
              + (SELECT count(*) FROM app.workspace_storage_limit WHERE workspace_id = '${gone}')`,
      ),
    ).toBe("0");
  });
});

describe("who sets a limit", () => {
  const as = (who: Name) => new Headers({ "x-account": ids[who] });
  const limitOf = async (who: Name, workspace = ws.other) => {
    const result = await listStorageLimits(as(who));
    if (result.status !== "ok") throw new Error(result.status);
    return result.limits.find(({ workspaceId }) => workspaceId === workspace);
  };
  const logged = async () => {
    const result = await listAccountEvents(as("boss"), {
      limit: 10,
      before: null,
      action: "storage_limit_changed",
    });
    if (result.status !== "ok") throw new Error(result.status);
    return result.items
      .filter(({ workspace }) => workspace?.id === ws.other)
      .map(({ actor, details }) => [actor?.id, details]);
  };

  it("is an instance admin, against the version that was read, and the log tells of it", async () => {
    sql(
      `DELETE FROM app.workspace_storage_limit WHERE workspace_id = '${ws.other}'`,
    );
    const GB = 1024 ** 3;
    const set = (maxBytes: number | null, version: number, id = ws.other) =>
      setStorageLimit(as("boss"), id, { maxBytes, version });
    expect(await limitOf("boss")).toEqual({
      workspaceId: ws.other,
      maxBytes: null,
      version: 0,
    });
    expect(await set(25 * GB, 0)).toEqual({ status: "changed", version: 1 });
    expect(await set(50 * GB, 0)).toEqual({ status: "conflict" });
    // The same again is no change.
    expect(await set(25 * GB, 1)).toEqual({ status: "changed", version: 1 });
    expect(await limitOf("boss")).toMatchObject({
      maxBytes: 25 * GB,
      version: 1,
    });
    expect(await set(null, 1)).toEqual({ status: "changed", version: 2 });
    expect(await set(GB, 0, randomUUID())).toEqual({ status: "not_found" });
    const told = (before: number | null, after: number | null) => [
      ids.boss,
      { secret: false, before, after },
    ];
    expect(await logged()).toEqual([told(25 * GB, null), told(null, 25 * GB)]);
  });

  it("is nobody else, not even an owner or a token", async () => {
    setLimit(7, ws.own);
    const set = `SELECT app.set_storage_limit('${ws.own}', 100, 1)`;
    const read = "SELECT count(*) FROM app.read_storage_limits()";
    for (const [who, token] of [
      ["owner", ""],
      ["member", ""],
      ["outsider", ""],
      ["half", ""],
      ["boss", tokens.boss.id],
      [null, ""],
    ] as const) {
      expect(acting(who, set, token), String(who)).toContain(
        "only an instance admin limits the storage",
      );
      expect(acting(who, read, token), String(who)).toBe("0");
      if (who && !token) expect(await limitOf(who, ws.own)).toBeUndefined();
    }
    await expect(
      setStorageLimit(as("owner"), ws.own, { maxBytes: 100, version: 1 }),
    ).rejects.toThrow("only an instance admin");
    const agent = as("boss");
    agent.set("authorization", `Bearer ${tokens.boss.token}`);
    expect(
      await setStorageLimit(agent, ws.own, { maxBytes: 100, version: 1 }),
    ).toEqual({ status: "token_not_allowed" });
    expect(
      sql(
        `SELECT max_bytes FROM app.workspace_storage_limit WHERE workspace_id = '${ws.own}'`,
      ),
    ).toBe("7");
  });

  it("learns nothing of what is stored, and nor does the app", () => {
    for (const statement of [
      "SELECT * FROM app.workspace_storage_change",
      "INSERT INTO app.workspace_storage_change VALUES (gen_random_uuid(), -1)",
      "SELECT * FROM app.workspace_storage_limit",
      "UPDATE app.workspace_storage_limit SET max_bytes = NULL",
      "DELETE FROM app.workspace_storage_limit",
      `SELECT app.require_storage('${ws.own}', 1)`,
      `SELECT app.add_storage('${ws.own}', -1)`,
    ]) {
      for (const who of ["boss", "owner", null] as const) {
        expect(acting(who, statement), statement).toContain(
          "permission denied",
        );
      }
    }
    for (const who of ["boss", "owner"] as const) {
      expect(
        acting(who, `SELECT app.settle_workspace_storage('${ws.own}')`),
      ).toContain("only the worker does this");
    }
  });
});
