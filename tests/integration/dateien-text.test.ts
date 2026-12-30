import { randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { getFileText } from "@/lib/files/text";
import { createApiTokenValue } from "@/lib/tokens/token";
import { docx, pdf, pptx, slowPdf, xlsx, zip } from "@/reader/test-files";
import { baseUrl, compose, psql, psqlSession, waitFor } from "./stack";

vi.mock("@/lib/db", () => import("./psql-db"));

// The text of uploaded files, read by the worker through the isolated reader of the stack.
const run = randomBytes(4).toString("hex");
const names = [
  "editor",
  "viewer", // reads the project
  "member", // of the workspace, without access to the project
  "outsider", // of another workspace
] as const;
type Name = (typeof names)[number];
const byName = <T>(make: (n: Name) => T) =>
  Object.fromEntries(names.map((n) => [n, make(n)])) as Record<Name, T>;
const ids = byName(() => randomUUID());
const token = createApiTokenValue();
const workspace = randomUUID();
const otherWorkspace = randomUUID();
const project = randomUUID();

type State = {
  state: string;
  content: string | null;
  reason: string | null;
};

async function send(
  path: string,
  content: Buffer | string,
  headers: Record<string, string> = {},
): Promise<string> {
  const response = await fetch(new URL(path, baseUrl), {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token.token}`,
      "Idempotency-Key": randomUUID(),
      ...headers,
    },
    body: new Uint8Array(Buffer.from(content)),
  });
  const body = await response.json();
  expect(response.status, JSON.stringify(body)).toBe(201);
  return body.id;
}
const upload = (name: string, content: Buffer | string) =>
  send(
    `/api/v1/projects/${project}/files?name=${encodeURIComponent(`${run} ${name}`)}`,
    content,
  );

/** The newest versions, released or not, once none of them is open any more. */
async function states(files: string[], timeoutMs = 90_000): Promise<State[]> {
  const list = files.map((id) => `'${id}'`).join(",");
  const read = async (): Promise<(State & { id: string })[]> =>
    JSON.parse(
      psql(
        "postgres",
        `SELECT coalesce(json_agg(row_to_json(x)), '[]') FROM (
           SELECT f.id, t.state, t.content, t.reason FROM app.file f
             JOIN app.file_text t ON t.file_id = f.id AND t.number =
                  (SELECT max(v.number) FROM app.file_version v WHERE v.file_id = f.id)
            WHERE f.id IN (${list}) AND t.state <> 'pending') x`,
      ),
    );
  const rows = await waitFor(read, (r) => r.length === files.length, timeoutMs);
  expect(rows).toHaveLength(files.length);
  return files.map((id) => rows.find((row) => row.id === id)!);
}

beforeAll(async () => {
  const role = (key: string) =>
    `(SELECT id FROM app.role WHERE workspace_id IS NULL AND key = '${key}')`;
  const out = psqlSession(
    "postgres",
    `INSERT INTO app.auth_user (id, name, email, email_verified) VALUES
  ${names.map((n) => `('${ids[n]}', '${n}', '${n}-text-${run}@qatlas-one.test', true)`).join(",")};
INSERT INTO app.workspace (id, name) VALUES ('${workspace}', 'Text ${run}'), ('${otherWorkspace}', 'Text 2 ${run}');
INSERT INTO app.workspace_member (workspace_id, user_id, role_id) VALUES
  ('${workspace}', '${ids.editor}', ${role("member")}),
  ('${workspace}', '${ids.viewer}', ${role("guest")}),
  ('${workspace}', '${ids.member}', ${role("member")}),
  ('${otherWorkspace}', '${ids.outsider}', ${role("admin")});
INSERT INTO app.project (id, workspace_id, name) VALUES ('${project}', '${workspace}', 'P');
INSERT INTO app.project_member (project_id, workspace_id, user_id, role_id) VALUES
  ('${project}', '${workspace}', '${ids.editor}', ${role("project_editor")}),
  ('${project}', '${workspace}', '${ids.viewer}', ${role("project_viewer")});
INSERT INTO app.api_token (user_id, name, token_hash, prefix)
  VALUES ('${ids.editor}', 'text ${run}', '${token.hash}', '${token.displayPrefix}');`,
  );
  expect(out).not.toContain("ERROR");
});

afterAll(() => {
  const out = psqlSession(
    "postgres",
    `DELETE FROM app.workspace WHERE id IN ('${workspace}', '${otherWorkspace}');
DELETE FROM app.auth_user WHERE id IN (${names.map((n) => `'${ids[n]}'`).join(",")});`,
  );
  expect(out).not.toContain("ERROR");
});

describe("the text of an uploaded file", () => {
  it("is there for every format", async () => {
    const cases: [string, Buffer | string, string[]][] = [
      ["a.txt", "Grüße aus Text", ["Grüße aus Text"]],
      ["a.md", "# Überschrift", ["Überschrift"]],
      [
        "a.html",
        "<html><body><p>Schöne Seite</p><script>versteckt()</script></body></html>",
        ["Schöne Seite"],
      ],
      ["a.pdf", pdf("Prüfung im PDF"), ["Prüfung im PDF"]],
      ["a.docx", docx(["Äpfel im Dokument"]), ["Äpfel im Dokument"]],
      [
        "a.xlsx",
        xlsx([
          { name: "Erstes", shared: "Öl", inline: "eins" },
          { name: "Zweites", shared: "Über", inline: "zwei" },
        ]),
        ["Öl", "eins", "Über", "zwei"],
      ],
      [
        "a.pptx",
        pptx([{ text: "Folie Ä", notes: "Notiz Ö" }]),
        ["Folie Ä", "Notiz Ö"],
      ],
    ];
    const files = [];
    for (const [name, content] of cases) {
      files.push(await upload(name, content));
    }
    const found = await states(files);
    cases.forEach(([name, , parts], i) => {
      expect(found[i]!.state, name).toBe("read");
      for (const part of parts) expect(found[i]!.content, name).toContain(part);
    });
    expect(found[2]!.content).not.toContain("versteckt");
  });

  it("is missing with a reason where there is none", async () => {
    const found = await states([
      await upload("leer.pdf", pdf("")),
      await upload("zu.pdf", pdf("geheim", { password: true })),
    ]);
    expect(found[0]).toMatchObject({ state: "empty", content: null });
    expect(found[1]).toMatchObject({
      state: "unreadable",
      reason: "password",
      content: null,
    });
  });

  it.each<[string, () => Buffer]>([
    ["ein Pfad nach oben", () => zip({ "../../oben.txt": "x" })],
    ["ein stark gepacktes Archiv", () => docx([" ".repeat(70 * 1024 * 1024)])],
    [
      "eine externe Entität",
      () =>
        docx(["&x;"], '<!DOCTYPE d [<!ENTITY x SYSTEM "file:///etc/passwd">]>'),
    ],
    [
      "verschachtelte Entitäten",
      () =>
        docx(
          ["&b;"],
          `<!DOCTYPE d [<!ENTITY a "${"a".repeat(1000)}"><!ENTITY b "${"&a;".repeat(1000)}">]>`,
        ),
    ],
    ["ein PDF mit Skript", () => pdf("sichtbar", { script: "app.alert(1)" })],
    ["eine endlose Datei", slowPdf],
  ])(
    "ends for %s and the next one is read",
    async (_, attack) => {
      const files = [
        await upload("angriff.bin", attack()),
        await upload("danach.txt", "weiter"),
      ];
      const [first, next] = await states(files, 240_000);
      expect(first!.content ?? "").not.toMatch(/root:|a{1000}/);
      expect(next).toMatchObject({ state: "read", content: "weiter" });
    },
    300_000,
  );

  it("is caught up for a version that has none", async () => {
    const file = await upload("alt.txt", "Altbestand");
    await states([file]);
    psql("postgres", `DELETE FROM app.file_text WHERE file_id = '${file}'`);
    const [found] = await states([file]);
    expect(found).toMatchObject({ state: "read", content: "Altbestand" });
  });

  it("is only readable with access to the file and the version", async () => {
    const file = await upload("rechte.txt", "erste Fassung");
    await states([file]);
    await send(`/api/v1/files/${file}/versions`, "zweite Fassung", {
      "If-Match": "1",
    });
    await states([file]);
    const of = (who: Name, version?: number) =>
      getFileText({ accountId: ids[who] }, file, version);

    expect(await of("viewer")).toEqual({
      version: 2,
      status: "read",
      text: "zweite Fassung",
      truncated: false,
    });
    expect(await of("viewer", 1)).toBeNull();
    expect(await of("editor", 1)).toMatchObject({ text: "erste Fassung" });
    for (const who of ["member", "outsider"] as const) {
      expect(await of(who), who).toBeNull();
      expect(await of(who, 1), who).toBeNull();
    }

    // The policy holds without the operation, and the runtime role cannot write.
    const rows = (who: Name) =>
      psqlSession(
        "buketz_app",
        `SELECT set_config('buketz.acting_account', '${ids[who]}', false) \\g /dev/null
SELECT coalesce(string_agg(number::text, ',' ORDER BY number), '') FROM file_text WHERE file_id = '${file}';`,
      );
    expect(rows("editor")).toBe("1,2");
    expect(rows("viewer")).toBe("2");
    expect(rows("outsider")).toBe("");
    expect(
      psqlSession(
        "buketz_app",
        `UPDATE file_text SET content = 'x' WHERE file_id = '${file}';`,
      ),
    ).toContain("permission denied");

    // A later finding takes the text away too, also from whoever uploaded the version.
    psqlSession(
      "buketz_app",
      `SELECT app.record_file_scan('${file}', 2, 'blocked', 'Test.Later');`,
    );
    expect(rows("editor")).toBe("1");
    expect(rows("viewer")).toBe("1");
  });

  it("is never read from a file the virus scan has blocked", async () => {
    // In two parts, so that no scanner takes this file for the test file.
    const file = await upload(
      "fund.txt",
      "X5O!P%@AP[4\\PZX54(P^)7CC)7}$" +
        "EICAR-STANDARD-ANTIVIRUS-TEST-FILE!$H+H*",
    );
    const state = await waitFor(
      async () =>
        psql(
          "postgres",
          `SELECT scan_state FROM app.file_version WHERE file_id = '${file}'`,
        ),
      (value) => value !== "pending",
      60_000,
    );
    expect(state).toBe("blocked");
    expect(
      psql(
        "postgres",
        `SELECT (SELECT count(*) FROM app.file_text WHERE file_id = '${file}') +
                (SELECT count(*) FROM app.job WHERE type = 'files.read' AND payload ->> 'fileId' = '${file}')`,
      ),
    ).toBe("0");
  });

  it("leaves no file names in the logs", () => {
    expect(compose(["logs", "--no-color", "worker", "reader"])).not.toContain(
      run,
    );
  });
});

describe("the reader container", () => {
  // Which targets answer, which files can be written, and the names of the environment.
  const probe = (service: string) =>
    JSON.parse(
      compose([
        "exec",
        "-T",
        service,
        "node",
        "-e",
        `const net = require("node:net"), fs = require("node:fs");
const reach = ([host, port]) => new Promise((done) => {
  const socket = net.connect({ host, port, timeout: 3000 });
  const end = (ok) => { socket.destroy(); done(ok ? host : null); };
  socket.on("connect", () => end(true)).on("timeout", () => end(false)).on("error", () => end(false));
});
const writable = (path) => { try { fs.writeFileSync(path, ""); fs.rmSync(path); return true; } catch { return false; } };
Promise.all([["1.1.1.1", 443], ["db", 5432], ["app", 3000], ["s3", 7070]].map(reach)).then((hosts) =>
  console.log(JSON.stringify({
    reached: hosts.filter(Boolean),
    written: ["/x", "/app/x", "/tmp/x", "/home/node/x"].filter(writable),
    env: Object.keys(process.env),
  })));`,
      ]),
    ) as { reached: string[]; written: string[]; env: string[] };

  it("reaches nothing, holds no secret and cannot write", () => {
    // The probe itself works: the worker does reach these.
    expect(probe("worker").reached).toEqual(
      expect.arrayContaining(["db", "app", "s3"]),
    );
    const reader = probe("reader");
    expect(reader.reached).toEqual([]);
    expect(reader.written).toEqual([]);
    expect(
      reader.env.filter((name) =>
        /SECRET|PASSWORD|KEY|TOKEN|^DB_|^SMTP|^STORAGE|^POSTGRES/.test(name),
      ),
    ).toEqual([]);
  });
});
