import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { crc32, deflateRawSync } from "node:zlib";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { beginUpload, releaseUpload } from "@/lib/files";
import { createApiTokenValue } from "@/lib/tokens/token";
import {
  baseUrl,
  compose,
  filesScanned,
  psql,
  psqlSession,
  waitFor,
} from "./stack";

// The virus scan of uploaded files against the stand-in of compose.ci.yaml (clamd.mjs). Only what
// happens with the scan turned off runs in this process through psql-db.ts, because the stack has
// it on. Everything is created and removed with SQL.
vi.mock("@/lib/db", async () => import("./psql-db"));

const run = randomBytes(4).toString("hex");
const names = ["uploader", "editor", "reader", "admin"] as const;
type Name = (typeof names)[number];
const byName = <T>(make: () => T) =>
  Object.fromEntries(names.map((n) => [n, make()])) as Record<Name, T>;
const ids = byName(() => randomUUID());
const tokens = byName(() => createApiTokenValue());
const workspace = randomUUID();
const project = randomUUID();
const task = randomUUID();
const userList = names.map((n) => `'${ids[n]}'`).join(",");
const others = ["editor", "reader"] as const;

// Put together here, so that no scanner takes this file for the test file.
const EICAR = [
  "X5O!P%@AP[4\\PZX54(P^)7CC)7}$",
  "EICAR-STANDARD-ANTIVIRUS-TEST-FILE!",
  "$H+H*",
].join("");
const THREAT = "Eicar-Test-Signature";

/** A ZIP with one entry. An encrypted one only says so, nobody opens it here. */
function zip(content: string, encrypted = false): Buffer<ArrayBuffer> {
  const name = Buffer.from("inhalt.txt");
  const data = encrypted
    ? Buffer.from(randomBytes(content.length + 12))
    : deflateRawSync(content);
  const common = Buffer.alloc(26);
  common.writeUInt16LE(20, 0);
  common.writeUInt16LE(encrypted ? 1 : 0, 2);
  common.writeUInt16LE(encrypted ? 0 : 8, 4);
  common.writeUInt32LE(crc32(content), 10);
  common.writeUInt32LE(data.length, 14);
  common.writeUInt32LE(content.length, 18);
  common.writeUInt16LE(name.length, 22);
  const local = Buffer.concat([Buffer.from("PK\x03\x04"), common, name, data]);
  const central = Buffer.concat([
    Buffer.from("PK\x01\x02\x14\0"),
    common,
    Buffer.alloc(14),
    name,
  ]);
  const end = Buffer.alloc(22);
  end.write("PK\x05\x06");
  end.writeUInt16LE(1, 8);
  end.writeUInt16LE(1, 10);
  end.writeUInt32LE(central.length, 12);
  end.writeUInt32LE(local.length, 16);
  return Buffer.concat([local, central, end]);
}

type FileInfo = {
  id: string;
  name: string;
  version: number;
  scanStatus: string;
  finding: unknown;
};
type Attachment = { id: string; file: string; [field: string]: unknown };
type Page<T> = { data: T[]; nextCursor: string };

const filesUrl = `/api/v1/projects/${project}/files`;
const fileUrl = ({ id }: { id: string }) => `/api/v1/files/${id}`;
const contentUrl = (file: { id: string }) => `${fileUrl(file)}/content`;
const taskUrl = `/api/v1/tasks/${task}`;
const send = (
  who: Name,
  method: string,
  url: string,
  body?: BodyInit,
  headers: Record<string, string> = {},
) =>
  fetch(new URL(url, baseUrl), {
    method,
    headers: {
      Authorization: `Bearer ${tokens[who].token}`,
      ...(method === "GET" ? {} : { "Idempotency-Key": randomUUID() }),
      ...headers,
    },
    body,
  });
async function ok<T>(request: Promise<Response>, status = 200): Promise<T> {
  const response = await request;
  const body = await response.json();
  expect(response.status, JSON.stringify(body)).toBe(status);
  return body;
}
const get = <T = FileInfo>(who: Name, url: string) =>
  ok<T>(send(who, "GET", url));
const upload = (name: string, content: BodyInit, who: Name = "uploader") =>
  ok<FileInfo>(
    send(who, "POST", `${filesUrl}?name=${encodeURIComponent(name)}`, content),
    201,
  );
const addVersion = (
  file: FileInfo,
  content: BodyInit,
  name: string,
  who: Name = "uploader",
) =>
  send(who, "POST", `${fileUrl(file)}/versions?name=${name}`, content, {
    "If-Match": String(file.version),
  });
const attach = (file: { id: string }) =>
  ok<Attachment>(
    send(
      "uploader",
      "POST",
      `${taskUrl}/attachments`,
      JSON.stringify({ file: file.id }),
      { "Content-Type": "application/json" },
    ),
    201,
  );
/** A refusal without what may differ: how a hidden file must look like an unknown one. */
const refusal = async (request: Promise<Response>) => {
  const response = await request;
  return { status: response.status, body: await response.json() };
};
const listed = async (who: Name) =>
  (await get<Page<FileInfo>>(who, `${filesUrl}?limit=100`)).data;
const attachments = async (who: Name) => [
  (await get<{ attachments: Attachment[] }>(who, taskUrl)).attachments,
  (await get<Page<Attachment>>(who, `${taskUrl}/attachments?limit=100`)).data,
];
const attachmentHistory = async (who: Name) =>
  (
    await get<
      Page<{
        field: string;
        newValue: unknown;
        actor: { account: { id: string } };
      }>
    >(who, `${taskUrl}/history?limit=100`)
  ).data
    .filter(({ field }) => field === "attachments")
    .map(({ newValue, actor }) => ({ newValue, by: actor.account.id }));

const changes = `/api/v1/workspaces/${workspace}/changes`;
const position = async (who: Name) =>
  (await get<Page<never>>(who, changes)).nextCursor;
const since = async (cursor: string, who: Name) =>
  (
    await get<
      Page<{ type: string; id: string; kind: string; version: number }>
    >(who, `${changes}?limit=100&after=${cursor}`)
  ).data.map(({ type, id, kind, version }) => [type, id, kind, version]);

const scanned = () => filesScanned(workspace);

/** The cookie of a new session, for the pages. */
function signedIn(who: Name): string {
  const secret = compose([
    "exec",
    "-T",
    "app",
    "printenv",
    "BETTER_AUTH_SECRET",
  ]);
  const session = randomBytes(24).toString("hex");
  const signature = createHmac("sha256", secret.trim())
    .update(session)
    .digest("base64");
  psql(
    "postgres",
    `INSERT INTO app.auth_session (expires_at, token, updated_at, user_id)
     VALUES (now() + interval '1 hour', '${session}', now(), '${ids[who]}')`,
  );
  return `buketz.session_token=${encodeURIComponent(`${session}.${signature}`)}`;
}

beforeAll(() => {
  const role = (key: string) =>
    `(SELECT id FROM app.role WHERE workspace_id IS NULL AND key = '${key}')`;
  const out = psqlSession(
    "postgres",
    `INSERT INTO app.auth_user (id, name, email, email_verified, two_factor_enabled) VALUES
  ${names.map((n) => `('${ids[n]}', '${n}', '${n}-virenscan-${run}@buketz.test', true, ${n === "admin"})`).join(",")};
INSERT INTO app.auth_two_factor (secret, backup_codes, user_id, verified) VALUES ('x', 'x', '${ids.admin}', true);
INSERT INTO app.instance_admin (user_id) VALUES ('${ids.admin}');
INSERT INTO app.api_token (user_id, name, token_hash, prefix) VALUES
  ${names.map((n) => `('${ids[n]}', 'virenscan', '${tokens[n].hash}', 'p')`).join(",")};
INSERT INTO app.workspace (id, name) VALUES ('${workspace}', 'Virenscan ${run}');
INSERT INTO app.project (id, workspace_id, name) VALUES ('${project}', '${workspace}', 'P');
INSERT INTO app.workspace_member (workspace_id, user_id, role_id) VALUES
  ${names
    .slice(0, 3)
    .map((n) => `('${workspace}', '${ids[n]}', ${role("member")})`)
    .join(",")};
INSERT INTO app.project_member (project_id, workspace_id, user_id, role_id) VALUES
  ${(["uploader", "editor", "reader"] as const).map((n) => `('${project}', '${workspace}', '${ids[n]}', ${role(n === "reader" ? "project_viewer" : "project_editor")})`).join(",")};
WITH assigned AS (
  INSERT INTO app.task_project (task_id, project_id, workspace_id) VALUES ('${task}', '${project}', '${workspace}') RETURNING task_id)
INSERT INTO app.task (id, workspace_id, title, status_id)
  SELECT task_id, '${workspace}', 'T', (SELECT id FROM app.task_status WHERE workspace_id = '${workspace}' LIMIT 1) FROM assigned;`,
  );
  expect(out).not.toContain("ERROR");
});

afterAll(() => {
  const out = psqlSession(
    "postgres",
    `DELETE FROM app.auth_rate_limit WHERE key LIKE '%|/api/v1' AND split_part(key, '|', 1) IN
  (SELECT id::text FROM app.api_token WHERE user_id IN (${userList}));
DELETE FROM app.workspace WHERE id = '${workspace}';
DELETE FROM app.auth_user WHERE id IN (${userList});
DELETE FROM app.file_finding WHERE workspace_id = '${workspace}';
INSERT INTO app.job (type) VALUES ('files.cleanup');`,
  );
  expect(out).toBe("");
});

// More requests than one token may send in the time the tests take.
beforeEach(() => {
  psql(
    "postgres",
    "DELETE FROM app.auth_rate_limit WHERE key LIKE '%|/api/v1' AND count > 60",
  );
});

describe("until the scanner has answered", () => {
  it("only the uploader sees a file, everybody else once it is released", async () => {
    const known = await upload("Vertrag.txt", "Fassung eins");
    await attach(known);
    await scanned();
    const before = await Promise.all(others.map(attachments));
    const start = await position("reader");
    const own = await position("uploader");
    const unknown = { id: randomUUID() };

    compose(["stop", "-t", "0", "clamav"]);
    let file: FileInfo;
    let attachment: Attachment;
    try {
      file = await upload("Neu.txt", "neuer Inhalt");
      expect(file).toMatchObject({ scanStatus: "pending", finding: null });
      attachment = await attach(file);
      expect(
        await ok(
          addVersion(known, "Fassung zwei, laenger", "Geheimer Name.txt"),
          201,
        ),
      ).toMatchObject({ version: 2, scanStatus: "pending" });

      for (const who of others) {
        for (const [hidden, none] of [
          [fileUrl(file), fileUrl(unknown)],
          [contentUrl(file), contentUrl(unknown)],
          [
            `/api/v1/attachments/${attachment.id}`,
            `/api/v1/attachments/${unknown.id}`,
          ],
        ] as const) {
          const refused = await refusal(send(who, "GET", hidden));
          expect(refused.status).toBe(404);
          expect(refused).toEqual(await refusal(send(who, "GET", none)));
        }
        expect(await listed(who)).toMatchObject([
          { name: "Vertrag.txt", size: 12, version: 1, scanStatus: "clean" },
        ]);
        expect(await get(who, fileUrl(known))).toMatchObject({
          name: "Vertrag.txt",
          size: 12,
          version: 1,
          scanStatus: "clean",
          finding: null,
        });
        const content = await send(who, "GET", contentUrl(known));
        expect(content.headers.get("etag")).toBe('"1"');
        expect(content.headers.get("content-disposition")).toContain("Vertrag");
        expect(await content.text()).toBe("Fassung eins");
        expect(await since(start, who)).toEqual([]);
      }
      expect(await Promise.all(others.map(attachments))).toEqual(before);
      expect(await attachmentHistory("editor")).toHaveLength(1);
      // What names the file is refused as if it did not exist.
      const json = { "Content-Type": "application/json" };
      const attaching = ({ id }: { id: string }) =>
        refusal(
          send(
            "editor",
            "POST",
            `${taskUrl}/attachments`,
            JSON.stringify({ file: id }),
            json,
          ),
        );
      expect(await attaching(file)).toEqual(await attaching(unknown));
      expect((await addVersion(file, "x", "x", "editor")).status).toBe(404);

      expect(await listed("uploader")).toMatchObject([
        { name: "Neu.txt", scanStatus: "pending" },
        { name: "Geheimer Name.txt", version: 2, scanStatus: "pending" },
      ]);
      const content = await send("uploader", "GET", contentUrl(file));
      expect(await content.text()).toBe("neuer Inhalt");
      expect((await attachments("uploader"))[0]).toMatchObject([
        { name: "Geheimer Name.txt" },
        { id: attachment.id, scanStatus: "pending" },
      ]);
      expect(await since(own, "uploader")).toEqual([
        ["file", file.id, "upsert", 1],
        ["task_attachment", attachment.id, "upsert", null],
        ["file", known.id, "upsert", 2],
      ]);

      // For the uploader the own version counts. Another editor learns nothing from a conflict.
      expect(
        await refusal(addVersion(known, "drei", "Vertrag.txt")),
      ).toMatchObject({ status: 409, body: { error: { currentVersion: 2 } } });

      // The scanner was asked in vain, and that released nothing.
      const tried = await waitFor(
        async () =>
          psql(
            "postgres",
            `SELECT bool_and(j.attempts > 0 AND v.scan_state = 'pending') FROM app.job j
               JOIN app.file_version v ON v.file_id = (j.payload ->> 'fileId')::uuid AND v.number = (j.payload ->> 'version')::int
              WHERE j.type = 'files.scan' AND j.status = 'queued' AND v.workspace_id = '${workspace}'`,
          ),
        (value) => value === "t",
        60_000,
        500,
      );
      expect(tried).toBe("t");
    } finally {
      compose(["up", "-d", "--no-deps", "--wait", "clamav"]);
    }
    psql(
      "postgres",
      "UPDATE app.job SET run_at = now() WHERE type = 'files.scan' AND status = 'queued'",
    );
    await scanned();

    for (const who of others) {
      expect(await get(who, fileUrl(file))).toMatchObject({
        name: "Neu.txt",
        scanStatus: "clean",
      });
      expect(await get(who, fileUrl(known))).toMatchObject({
        name: "Geheimer Name.txt",
        version: 2,
      });
      expect((await attachments(who))[0]).toHaveLength(2);
    }
    // Each release tells the others, whatever came first.
    expect((await since(start, "reader")).sort()).toEqual(
      [
        ["file", file.id, "upsert", 1],
        ["task_attachment", attachment.id, "upsert", null],
        ["file", known.id, "upsert", 2],
      ].sort(),
    );
    expect((await attachmentHistory("editor")).at(-1)).toEqual({
      newValue: { file: file.id, name: "Neu.txt" },
      by: ids.uploader,
    });
  });

  it("two editors do not learn of each other's version", async () => {
    const base = await upload("Beide.txt", "eins");
    await scanned();
    compose(["stop", "-t", "0", "clamav"]);
    try {
      await ok(addVersion(base, "zwei", "Beide.txt"), 201);
      // Without a conflict, which would tell. The number is already the one after the other.
      expect(
        await ok(addVersion(base, "drei", "Beide.txt", "editor"), 201),
      ).toMatchObject({ version: 3 });
      expect(await get("uploader", fileUrl(base))).toMatchObject({
        version: 2,
      });
      expect(await get("reader", fileUrl(base))).toMatchObject({ version: 1 });
    } finally {
      compose(["up", "-d", "--no-deps", "--wait", "clamav"]);
    }
    psql(
      "postgres",
      "UPDATE app.job SET run_at = now() WHERE type = 'files.scan' AND status = 'queued'",
    );
    await scanned();
    expect(await get("uploader", fileUrl(base))).toMatchObject({ version: 3 });
  });
});

describe("a finding", () => {
  it("blocks the file for everybody and tells only the uploader why", async () => {
    const known = await upload("Sauber.txt", "sauber");
    await attach(known);
    await scanned();
    const start = await position("reader");
    const history = await attachmentHistory("editor");
    const alone = await upload("Einzeln.com", EICAR);
    const packed = await upload("Gepackt.zip", zip(EICAR));
    await attach(alone);
    await ok(addVersion(known, `mit ${EICAR}`, "Verseucht.txt"), 201);
    await scanned();

    for (const [file, name] of [
      [alone, "Einzeln.com"],
      [packed, "Gepackt.zip"],
    ] as const) {
      expect(await get("uploader", fileUrl(file))).toMatchObject({
        scanStatus: "blocked",
        finding: { version: 1, name, threat: THREAT },
      });
      for (const query of ["", "?disposition=inline"]) {
        const refused = await refusal(
          send("uploader", "GET", contentUrl(file) + query),
        );
        expect(refused).toMatchObject({
          status: 403,
          body: { error: { code: "file_blocked" } },
        });
        expect(refused.body.error.message).toContain(THREAT);
      }
      for (const who of others) {
        expect((await send(who, "GET", fileUrl(file))).status).toBe(404);
        expect((await send(who, "GET", contentUrl(file))).status).toBe(404);
      }
    }
    // The version before stays valid, for the uploader as well.
    for (const who of ["uploader", ...others] as const) {
      expect(await get(who, fileUrl(known))).toMatchObject({
        name: "Sauber.txt",
        version: 1,
        scanStatus: "clean",
        finding:
          who === "uploader"
            ? { version: 2, name: "Verseucht.txt", threat: THREAT }
            : null,
      });
      const content = await send(who, "GET", contentUrl(known));
      expect(await content.text()).toBe("sauber");
    }
    for (const who of others) {
      expect(JSON.stringify(await listed(who))).not.toMatch(
        /Einzeln|Gepackt|Verseucht/,
      );
      expect(JSON.stringify(await attachments(who))).not.toContain(alone.id);
      expect(await since(start, who)).toEqual([]);
    }
    expect(await attachmentHistory("editor")).toEqual(history);
    expect(await attachmentHistory("uploader")).toEqual(history);

    // A clean version of it is a file like any other.
    await ok(addVersion(alone, "bereinigt", "Einzeln.com"), 201);
    await scanned();
    expect(await get("reader", fileUrl(alone))).toMatchObject({
      version: 2,
      scanStatus: "clean",
      finding: null,
    });

    // The log of the instance admin outlives the file and does not know its name.
    const log = (who: Name) =>
      psqlSession(
        "buketz_app",
        `SELECT set_config('buketz.acting_account', '${ids[who]}', false) \\g /dev/null
SELECT row_to_json(f) FROM file_finding f WHERE workspace_id = '${workspace}';`,
      );
    psql("postgres", `DELETE FROM app.file WHERE id = '${packed.id}'`);
    const entries = log("admin").split("\n");
    expect(entries).toHaveLength(3);
    for (const entry of entries) {
      expect(JSON.parse(entry)).toEqual({
        id: expect.any(Number),
        found_at: expect.any(String),
        workspace_id: workspace,
        account_id: ids.uploader,
        threat: THREAT,
      });
    }
    expect(log("uploader")).toBe("");

    const open = (who: Name) =>
      fetch(new URL("/admin/virenscan", baseUrl), {
        headers: { Cookie: signedIn(who) },
        redirect: "manual",
      });
    expect((await open("uploader")).status).toBe(404);
    const page = await open("admin");
    expect(page.status).toBe(200);
    const html = (await page.text()).replaceAll("<!-- -->", "");
    expect(html).toContain(`Schadsoftware: ${THREAT}`);
    expect(html).toContain(`Workspace: Virenscan ${run}`);
    expect(html).toContain("Konto: uploader");
    expect(html).toContain("Signaturen vom");
    expect(html).not.toMatch(/Einzeln|Gepackt|Verseucht|Sauber\.txt/);
    expect((await send("admin", "GET", fileUrl(alone))).status).toBe(404);
  });

  it("of a later scan takes the file away from the others", async () => {
    const [first, single] = [
      await upload("Alt.txt", "eins"),
      await upload("Allein.txt", "allein"),
    ];
    const attachment = await attach(single);
    await scanned();
    await ok(addVersion(first, "zwei", "Alt neu.txt"), 201);
    await scanned();
    const start = await position("reader");
    expect(
      psqlSession(
        "buketz_app",
        `SELECT app.record_file_scan('${first.id}', 2, 'blocked', 'Test.Later') \\g /dev/null
SELECT app.record_file_scan('${single.id}', 1, 'blocked', 'Test.Later') \\g /dev/null`,
      ),
    ).toBe("");
    expect(await get("reader", fileUrl(first))).toMatchObject({
      name: "Alt.txt",
      version: 1,
    });
    expect((await send("reader", "GET", fileUrl(single))).status).toBe(404);
    expect(await since(start, "reader")).toEqual([
      ["file", first.id, "upsert", 1],
      ["file", single.id, "delete", null],
      ["task_attachment", attachment.id, "delete", null],
    ]);
    expect(JSON.stringify(await attachmentHistory("editor"))).not.toContain(
      "Allein.txt",
    );
    expect(await get("uploader", fileUrl(single))).toMatchObject({
      finding: { version: 1, threat: "Test.Later" },
    });
  });
});

describe("a file that was not scanned", () => {
  it("is usable and marked when it has a password", async () => {
    const content = zip("geheim", true);
    const file = await upload("Passwort.zip", content);
    await scanned();
    expect(await get("reader", fileUrl(file))).toMatchObject({
      scanStatus: "unscanned",
      finding: null,
    });
    const response = await send("reader", "GET", contentUrl(file));
    expect(Buffer.from(await response.arrayBuffer())).toEqual(content);
  });

  it("is released at once when the scan is turned off", async () => {
    vi.stubEnv("VIRUS_SCAN", "0");
    try {
      const actor = { accountId: ids.uploader };
      const begun = await beginUpload(actor, {
        projectId: project,
        name: "Ohne Scan.txt",
      });
      if (begun.status !== "begun") throw new Error(begun.status);
      const released = await releaseUpload(actor, begun.upload, {
        size: 0,
        sha256: "0".repeat(64),
        contentType: "application/octet-stream",
      });
      if (released.status !== "released") throw new Error(released.status);
      expect(released.file.scanStatus).toBe("unscanned");
      expect(await get("reader", fileUrl(released.file))).toMatchObject({
        name: "Ohne Scan.txt",
        scanStatus: "unscanned",
      });
    } finally {
      vi.unstubAllEnvs();
    }
  });
});

describe("the database", () => {
  it("lets nobody release a version past the scan", async () => {
    const file = await upload("Gesperrt.txt", EICAR);
    await scanned();
    const out = psqlSession(
      "buketz_app",
      `SELECT set_config('buketz.acting_account', '${ids.uploader}', false) \\g /dev/null
SELECT app.record_file_scan('${file.id}', 1, 'clean', NULL);
SELECT app.finish_file_scan('${file.id}', 1, 'clean', NULL, now());
UPDATE file SET only_for = NULL WHERE id = '${file.id}';
INSERT INTO file (workspace_id, project_id, name, created_by) VALUES ('${workspace}', '${project}', 'X', '${ids.uploader}');
INSERT INTO file_finding (workspace_id, threat) VALUES ('${workspace}', 'X');
UPDATE file_version SET scan_state = 'clean', threat = NULL WHERE file_id = '${file.id}';
SELECT app.release_unscanned_file('${file.id}', 1) \\g /dev/null
SELECT 'state ' || scan_state FROM file_version WHERE file_id = '${file.id}';
SELECT set_config('buketz.acting_account', '${ids.editor}', false) \\g /dev/null
SELECT 'editor sees ' || (SELECT count(*) FROM file WHERE id = '${file.id}') || (SELECT count(*) FROM file_version WHERE file_id = '${file.id}');
INSERT INTO task_attachment (task_id, workspace_id, project_id, file_id) VALUES ('${task}', '${workspace}', '${project}', '${file.id}');`,
    );
    expect(out.match(/ERROR: .*/g)).toEqual([
      expect.stringContaining("only the worker"),
      expect.stringContaining("permission denied"),
      expect.stringContaining("permission denied"),
      expect.stringContaining("row-level security"),
      expect.stringContaining("permission denied"),
      expect.stringContaining("row-level security"),
    ]);
    expect(out).toContain("state blocked");
    expect(out).toContain("editor sees 00");
  });
});

describe("after an outage of the scanner", () => {
  const health = async () => {
    const response = await fetch(new URL("/api/health", baseUrl));
    const { virusScan } = (await response.json()) as { virusScan: string };
    return { status: response.status, virusScan };
  };

  it("catches up on what waits and scans what was there before", async () => {
    const legacy = await upload("Bestand.txt", EICAR);
    await scanned();
    expect(await health()).toEqual({ status: 200, virusScan: "ok" });
    let waiting: FileInfo;
    compose(["stop", "-t", "0", "clamav"]);
    try {
      expect(await health()).toEqual({ status: 200, virusScan: "error" });
      // As if it had been uploaded before there was a scan.
      psql(
        "postgres",
        `UPDATE app.file_version SET scan_state = 'unscanned', threat = NULL, scanned_at = NULL, scan_tried_at = NULL
          WHERE file_id = '${legacy.id}';
         UPDATE app.file SET only_for = NULL WHERE id = '${legacy.id}'`,
      );
      waiting = await upload("Wartet.txt", "wartet");
      const job = `FROM app.job WHERE type = 'files.scan' AND payload ->> 'fileId' = '${waiting.id}'`;
      // The next attempt is the last one.
      await waitFor(
        async () =>
          psql(
            "postgres",
            `UPDATE app.job SET attempts = max_attempts - 1, run_at = now()
              WHERE status = 'queued' AND id IN (SELECT id ${job}) RETURNING 1`,
          ),
        (value) => value === "1",
        30_000,
        200,
      );
      const states = await waitFor(
        async () => psql("postgres", `SELECT string_agg(status, ',') ${job}`),
        (value) => value === "done",
        30_000,
        200,
      );
      expect(states).toBe("done");
    } finally {
      compose(["up", "-d", "--no-deps", "--wait", "clamav"]);
    }
    // The worker starts with a round, the next one follows a minute later.
    compose(["restart", "worker"]);
    const state = await waitFor(
      async () =>
        psql(
          "postgres",
          `SELECT string_agg(scan_state, ',' ORDER BY name) FROM app.file_version
            WHERE file_id IN ('${legacy.id}', '${waiting.id}')`,
        ),
      (value) => value === "blocked,clean",
      90_000,
      500,
    );
    expect(state).toBe("blocked,clean");
    expect((await send("reader", "GET", fileUrl(legacy))).status).toBe(404);
    expect(await get("reader", fileUrl(waiting))).toMatchObject({
      scanStatus: "clean",
    });
  });
});

// Last, because the others count what is in the project.
describe("on a page", () => {
  it("tells the scan state on a page only to who sees the file", async () => {
    const kind = psql(
      "postgres",
      `SELECT id FROM app.page_type WHERE workspace_id = '${workspace}' AND active LIMIT 1`,
    );
    compose(["stop", "-t", "0", "clamav"]);
    try {
      const file = await upload("Anlage.txt", "noch ungeprueft");
      const page = await ok<{ id: string }>(
        send(
          "uploader",
          "POST",
          `/api/v1/projects/${project}/pages`,
          JSON.stringify({
            title: "Anlagen",
            type: kind,
            content: `::file[x]{file="${file.id}"}`,
          }),
          { "Content-Type": "application/json" },
        ),
        201,
      );
      const html = async (who: Name) =>
        (
          await send(who, "GET", `/api/v1/pages/${page.id}/content?format=html`)
        ).text();
      expect(await html("uploader")).toContain("Wird auf Viren geprüft.");
      for (const who of others) {
        const seen = await html(who);
        expect(seen).toContain("Keine Berechtigung");
        expect(seen).not.toMatch(/Anlage\.txt|Viren/);
      }
    } finally {
      compose(["up", "-d", "--no-deps", "--wait", "clamav"]);
    }
    await scanned();
  });
});
