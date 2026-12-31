import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApiTokenValue } from "@/lib/tokens/token";
import { isStored } from "./nothing-left";
import {
  baseUrl,
  compose,
  filesScanned,
  psql,
  psqlSession,
  waitFor,
} from "./stack";

// Files of the chat over HTTP: who reads one, at every address there is, what a message takes, the virus scan, how they
// end, the copy into a place and what they count. Everything is removed with SQL.
const run = randomBytes(4).toString("hex");
const names = ["owner", "anna", "ben", "cara", "guest"] as const;
type Name = (typeof names)[number];
const byName = <T>(make: (n: Name) => T) =>
  Object.fromEntries(names.map((n) => [n, make(n)])) as Record<Name, T>;
const ids = byName(() => randomUUID());
const tokens = byName(() => createApiTokenValue());
const sessions = byName(() => randomBytes(24).toString("hex"));
const cookies = {} as Record<Name, string>;
const ws = randomUUID();
/** anna edits in the first two, ben only sees the project and nothing of the others. */
const place = {
  project: randomUUID(),
  teamspace: randomUUID(),
  archived: randomUUID(),
};
const folder = randomUUID();

const list = (values: string[]) => values.map((v) => `'${v}'`).join(",");
const sql = (text: string) => psql("postgres", text);
const admin = (text: string) =>
  expect(psqlSession("postgres", text), text).not.toMatch(/ERROR|FATAL/);
/** A statement of the runtime role, without an account as the worker. */
const asRole = (statement: string, who?: Name) =>
  psqlSession(
    "buketz_app",
    `BEGIN;
SELECT set_config('buketz.acting_account', '${who ? ids[who] : ""}', true) \\g /dev/null
${statement};
COMMIT;`,
  );

type Credential = Name | { token: string };
const V1 = `/api/v1/workspaces/${ws}`;
const CHANNELS = `${V1}/chat-channels`;
const send = (
  method: string,
  path: string,
  who: Credential,
  body?: object | string | Uint8Array<ArrayBuffer> | ReadableStream<Uint8Array>,
  init: RequestInit = {},
) => {
  const isRaw =
    typeof body === "string" ||
    body instanceof Uint8Array ||
    body instanceof ReadableStream;
  return fetch(new URL(path, baseUrl), {
    method,
    ...init,
    headers: {
      ...(typeof who === "string"
        ? { Cookie: cookies[who], Origin: new URL(baseUrl).origin }
        : { Authorization: `Bearer ${who.token}` }),
      ...(method !== "GET" && { "Idempotency-Key": randomUUID() }),
      ...(body && !isRaw && { "Content-Type": "application/json" }),
      ...(init.headers as Record<string, string>),
    },
    body: isRaw ? body : body && JSON.stringify(body),
    ...(body instanceof ReadableStream && { duplex: "half" }),
  } as RequestInit);
};
// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function ok<T = any>(answer: Promise<Response>, status = 200) {
  const response = await answer;
  const text = await response.text();
  expect(response.status, text).toBe(status);
  return (text ? JSON.parse(text) : null) as T;
}

type Uploaded = {
  id: string;
  contentType: string;
  size: number;
  scanStatus: string;
  hasPreview: boolean;
};
type Message = {
  id: string;
  version: number;
  revision: number;
  body: string | null;
  files: (Uploaded & { name: string })[];
};

async function channel(kind: "open" | "private", ...others: Name[]) {
  const made = await ok<{ id: string }>(
    send("POST", CHANNELS, "anna", { name: "Runde", kind }),
    201,
  );
  for (const other of others) {
    await ok(
      send("POST", `${CHANNELS}/${made.id}/members`, "anna", {
        accountId: ids[other],
      }),
      204,
    );
  }
  return made.id;
}
const uploadTo = (
  at: string,
  who: Credential,
  name: string,
  content: string | Uint8Array<ArrayBuffer> | ReadableStream<Uint8Array>,
  init?: RequestInit,
) =>
  send(
    "POST",
    `${CHANNELS}/${at}/files?name=${encodeURIComponent(name)}`,
    who,
    content,
    init,
  );
const upload = async (
  at: string,
  who: Name = "anna",
  name = `Datei ${run}.txt`,
  content: string | Uint8Array<ArrayBuffer> = "Inhalt",
) => ok<Uploaded>(uploadTo(at, who, name, content), 201);
const messageAt = (at: string, id: string, thread?: string) =>
  thread
    ? `${CHANNELS}/${at}/messages/${thread}/replies`
    : `${CHANNELS}/${at}/messages${id && `/${id}`}`;
const write = (
  at: string,
  who: Name,
  message: { id?: string; body?: string; files?: string[] },
  thread?: string,
) =>
  send("POST", messageAt(at, "", thread), who, {
    ...{ id: randomUUID(), body: "" },
    ...message,
  });
const read = (at: string, id: string, who: Name = "ben") =>
  ok<Message>(send("GET", messageAt(at, id), who));
/** A message of anna with one file, scanned. */
async function sent(at: string, name?: string, content?: string) {
  const file = await upload(at, "anna", name, content);
  await filesScanned(ws);
  const { id } = await ok<{ id: string }>(
    write(at, "anna", { files: [file.id] }),
    201,
  );
  return { id, file };
}
const contentOf = (id: string, who: Credential = "ben") =>
  send("GET", `/api/v1/files/${id}/content`, who);
const keyOf = (id: string) =>
  sql(`SELECT storage_key FROM app.file_version WHERE file_id = '${id}'`);
const rowsOf = (id: string) =>
  sql(`SELECT count(*) FROM app.file WHERE id = '${id}'`);
const scan = (id: string, result: string, threat = "NULL") =>
  expect(
    asRole(`SELECT app.record_file_scan('${id}', 1, '${result}', ${threat})`),
  ).toBe("");

const PNG = new Uint8Array(
  Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
    "base64",
  ),
);
// Put together here, so that no scanner takes this file for the test file.
const EICAR = [
  "X5O!P%@AP[4\\PZX54(P^)7CC)7}$",
  "EICAR-STANDARD-ANTIVIRUS-TEST-FILE!",
  "$H+H*",
].join("");

beforeAll(() => {
  const secret = compose([
    "exec",
    "-T",
    "app",
    "printenv",
    "BETTER_AUTH_SECRET",
  ]).trim();
  for (const n of names) {
    const signature = createHmac("sha256", secret)
      .update(sessions[n])
      .digest("base64");
    cookies[n] =
      `qatlas-one.session_token=${encodeURIComponent(`${sessions[n]}.${signature}`)}`;
  }
  const role = (key: string) =>
    `(SELECT id FROM app.role WHERE workspace_id IS NULL AND key = '${key}')`;
  admin(`INSERT INTO app.auth_user (id, name, email, email_verified) VALUES
  ${names.map((n) => `('${ids[n]}', '${n}', '${n}-chatfiles-${run}@qatlas-one.test', true)`).join(",")};
INSERT INTO app.auth_session (id, expires_at, token, updated_at, user_id) VALUES
  ${names.map((n) => `('${randomUUID()}', now() + interval '1 hour', '${sessions[n]}', now(), '${ids[n]}')`).join(",")};
INSERT INTO app.workspace (id, name) VALUES ('${ws}', 'ChatFiles ${run}');
INSERT INTO app.workspace_member (workspace_id, user_id, role_id) VALUES
  ${names.map((n) => `('${ws}', '${ids[n]}', ${role(n === "owner" || n === "guest" ? n : "member")})`).join(",")};
INSERT INTO app.api_token (user_id, name, token_hash, prefix) VALUES
  ${names.map((n) => `('${ids[n]}', 'chatfiles ${run}', '${tokens[n].hash}', '${tokens[n].displayPrefix}')`).join(",")};
INSERT INTO app.project (id, workspace_id, name) VALUES ('${place.project}', '${ws}', 'Projekt');
INSERT INTO app.teamspace (id, workspace_id, name, archived_at) VALUES
  ('${place.teamspace}', '${ws}', 'Handbuch', NULL), ('${place.archived}', '${ws}', 'Archiv', now());
INSERT INTO app.place_member (place_id, workspace_id, kind, user_id, role_id) VALUES
  ('${place.project}', '${ws}', 'project', '${ids.anna}', ${role("project_editor")}),
  ('${place.project}', '${ws}', 'project', '${ids.ben}', ${role("project_viewer")}),
  ('${place.teamspace}', '${ws}', 'teamspace', '${ids.anna}', ${role("project_editor")}),
  ('${place.archived}', '${ws}', 'teamspace', '${ids.anna}', ${role("project_editor")});
INSERT INTO app.file_folder (id, workspace_id, place_id, name) VALUES ('${folder}', '${ws}', '${place.project}', 'Belege');`);
});

afterAll(() => {
  const accounts = list(Object.values(ids));
  admin(`DELETE FROM app.auth_rate_limit WHERE key LIKE '%|/api/v1' AND split_part(key, '|', 1) IN
  (SELECT id::text FROM app.api_token WHERE user_id IN (${accounts}) UNION SELECT unnest(ARRAY[${accounts}]));
DELETE FROM app.workspace WHERE id = '${ws}';
DELETE FROM app.auth_user WHERE id IN (${accounts});
DELETE FROM app.file_finding WHERE workspace_id = '${ws}';
INSERT INTO app.job (type) VALUES ('files.cleanup');`);
});

describe("who reads a file", () => {
  it("is whoever reads its message, and everybody else gets the answer for a file that is not there", async () => {
    const at = await channel("private", "ben");
    const name = `Geheim ${run}.html`;
    const picture = await upload(at, "anna", `Bild ${run}.png`, PNG);
    // The answer is kept for a day.
    expect(picture).toEqual({
      ...{ id: picture.id, contentType: "image/png", size: PNG.length },
      ...{ scanStatus: "pending", hasPreview: false },
    });
    const page = await upload(at, "anna", name, `<p>${run}</p>`);
    await filesScanned(ws);

    const none = randomUUID();
    const json = (fileId: string) => ({
      files: [fileId],
      projectId: place.project,
    });
    /** Every address that takes the id of a file. */
    const addresses = (id: string): [string, string, object?][] => [
      ["GET", `/api/v1/files/${id}`],
      ["GET", `/api/v1/files/${id}/content`],
      [
        "GET",
        `/api/v1/files/${id}/content?disposition=inline&purpose=thumbnail`,
      ],
      ["GET", `/api/v1/files/${id}/usages`],
      ["PATCH", `/api/v1/files/${id}`, { name: "x", currentName: name }],
      ["POST", `/api/v1/files/${id}/versions`, new Uint8Array([1])],
      ["POST", `/api/v1/files/${id}/versions/1/restore`],
      ["POST", "/api/v1/files/copy", json(id)],
      ["POST", "/api/v1/files/move", json(id)],
      ["POST", "/api/v1/files/delete", { files: [id] }],
      ["GET", `/api/html-sources/${id}`],
      ["GET", `/api/html-pages/${id}`],
      ["POST", `/api/html-runs/${id}`],
      ["GET", `${V1}/chat-links?targets=file:${id}`],
      [
        "POST",
        `${CHANNELS}/${at}/files/${id}/copy`,
        { projectId: place.project },
      ],
    ];
    const hiddenFrom = async (who: Credential, id = page.id) => {
      const known = addresses(id);
      for (const [n, [method, path, body]] of addresses(none).entries()) {
        const init = {
          headers: { "If-Match": "1", "Sec-Fetch-Site": "same-origin" },
        };
        const ask = async ([of, to, sent]: [string, string, object?]) => {
          const response = await send(of, to, who, sent, init);
          return `${response.status} ${(await response.text()).replaceAll(id, none)}`;
        };
        expect(
          await ask(known[n]!),
          `${JSON.stringify(who)} ${method} ${path}`,
        ).toBe(await ask([method, path, body]));
      }
    };
    // Nobody but anna knows of it yet, and nobody else can send it.
    await hiddenFrom("ben");
    await hiddenFrom("owner");
    await ok(write(at, "ben", { files: [page.id] }), 400);
    expect((await contentOf(page.id, "anna")).status).toBe(200);

    const message = await ok<Message>(
      write(at, "anna", { files: [page.id, picture.id] }),
      201,
    );
    expect(JSON.stringify(message)).not.toContain(run);
    expect(message.files.map(({ id }) => id)).toEqual([page.id, picture.id]);
    expect(await read(at, message.id)).toMatchObject({
      body: "",
      files: [
        { id: page.id, name, scanStatus: "clean", hasPreview: false },
        { id: picture.id, name: `Bild ${run}.png`, hasPreview: true },
      ],
    });

    for (const who of ["owner", "cara", "guest"] as const) {
      await hiddenFrom(who);
      await hiddenFrom(who, picture.id);
    }
    // For a token without a level there is no chat, not even for one of ben or anna.
    await hiddenFrom({ token: tokens.anna.token });
    await hiddenFrom({ token: tokens.ben.token });

    // ben reads them where every file is read, and nowhere else.
    const content = await send(
      "GET",
      `/api/v1/files/${picture.id}/content?disposition=inline`,
      "ben",
    );
    expect(content.headers.get("content-disposition")).toMatch(/^inline/);
    expect(new Uint8Array(await content.arrayBuffer())).toEqual(PNG);
    const source = () => send("GET", `/api/html-sources/${page.id}`, "ben");
    expect(await ok(source())).toMatchObject({ text: `<p>${run}</p>` });
    const start = await ok<{ url: string }>(
      send("POST", `/api/html-runs/${page.id}`, "ben", undefined, {
        headers: { "Sec-Fetch-Site": "same-origin" },
      }),
    );
    const open = async () =>
      (await fetch(start.url, { headers: { "Sec-Fetch-Dest": "iframe" } }))
        .status;
    expect(await open()).toBe(200);
    for (const who of ["ben", "anna"] as const) {
      expect((await send("GET", `/api/v1/files/${page.id}`, who)).status).toBe(
        404,
      );
      expect(
        asRole(
          `SELECT (SELECT count(*) FROM file) + (SELECT count(*) FROM file_version) + (SELECT count(*) FROM file_text)`,
          who,
        ),
      ).toBe("0");
      const entries = await ok(
        send("GET", `${V1}/file-entries?limit=100`, who),
      );
      expect(JSON.stringify(entries)).not.toContain(page.id);
      const targets = await ok(
        send("GET", `${V1}/chat-links?targets=file:${page.id}`, who),
      );
      expect(targets.data).toEqual([
        { kind: "file", id: page.id, access: false },
      ]);
    }
    expect(
      sql(`SELECT (SELECT count(*) FROM app.search_entry e WHERE e.object_id IN ('${page.id}', '${picture.id}'))
                + (SELECT count(*) FROM app.change c WHERE c.object_id IN ('${page.id}', '${picture.id}'))
                + (SELECT count(*) FROM app.audit_item i WHERE i.object_id IN ('${page.id}', '${picture.id}'))
                + (SELECT count(*) FROM app.idempotency_key k WHERE k.account_id = '${ids.anna}' AND k.response_body LIKE '%${run}%')`),
    ).toBe("0");

    // Whoever leaves the channel loses them at once, also what is open already.
    await ok(send("POST", `${CHANNELS}/${at}/leave`, "ben"), 204);
    await hiddenFrom("ben");
    await hiddenFrom("ben", picture.id);
    expect(await open()).toBe(404);
    // So does whoever uploaded it.
    await ok(
      send("POST", `${CHANNELS}/${at}/members`, "anna", {
        accountId: ids.cara,
      }),
      204,
    );
    await ok(send("POST", `${CHANNELS}/${at}/leave`, "anna"), 204);
    await hiddenFrom("anna");
    expect((await contentOf(page.id, "cara")).status).toBe(200);
  });

  it("is only the other one in a direct conversation", async () => {
    const { id: at } = await ok<{ id: string }>(
      send("PUT", `${V1}/chat-conversations/${ids.ben}`, "anna"),
    );
    const file = await upload(at);
    await filesScanned(ws);
    expect((await contentOf(file.id)).status).toBe(404);
    const { id } = await ok<Message>(
      write(at, "anna", { files: [file.id] }),
      201,
    );
    expect((await read(at, id)).files).toMatchObject([{ id: file.id }]);
    expect(await (await contentOf(file.id)).text()).toBe("Inhalt");
    for (const who of [
      "owner",
      "cara",
      "guest",
      { token: tokens.anna.token },
    ] as const) {
      expect((await contentOf(file.id, who)).status).toBe(404);
    }
  });

  it("is nobody while the channel is in the trash", async () => {
    const at = await channel("open", "ben");
    const { file } = await sent(at);
    // Everybody but a guest reads an open one.
    expect((await contentOf(file.id, "cara")).status).toBe(200);
    expect((await contentOf(file.id, "guest")).status).toBe(404);
    await ok(
      send("DELETE", `${CHANNELS}/${at}`, "anna", undefined, {
        headers: { "If-Match": "1" },
      }),
      204,
    );
    for (const who of ["anna", "ben", "owner"] as const) {
      expect((await contentOf(file.id, who)).status, who).toBe(404);
    }
    await ok(send("POST", `${CHANNELS}/${at}/restore`, "anna", { version: 2 }));
    expect((await contentOf(file.id)).status).toBe(200);
  });
});

describe("a message", () => {
  it("takes ten own files of its channel that hang on no other one", async () => {
    const at = await channel("open", "ben");
    const other = await channel("open", "ben");
    const own: string[] = [];
    for (let i = 0; i < 11; i++) own.push((await upload(at)).id);
    const foreign = (await upload(at, "ben")).id;
    const elsewhere = (await upload(other)).id;
    const id = randomUUID();
    const refused = async (files: string[], thread?: string) => {
      const { error } = await ok(
        write(at, "anna", { id, body: "Text", files }, thread),
        400,
      );
      expect(error).toMatchObject({ code: "invalid_request", field: "files" });
      return error.message as string;
    };
    const why = await refused(own);
    for (const files of [
      [own[0]!, own[0]!],
      [own[0]!, foreign],
      [elsewhere],
      [randomUUID()],
    ]) {
      expect(await refused(files)).toBe(why);
    }
    expect((await send("GET", messageAt(at, id), "anna")).status).toBe(404);
    // Without a text it needs one.
    await ok(write(at, "anna", { id }), 400);

    const first = await ok<Message>(
      write(at, "anna", { id, files: own.slice(0, 10) }),
      201,
    );
    expect(first.files).toHaveLength(10);
    await refusedReply();
    // The same id again changes nothing, whatever comes with it.
    const again = await ok<Message>(
      write(at, "anna", { id, body: "anders", files: [own[10]!] }),
    );
    expect(again.files.map((file) => file.id)).toEqual(own.slice(0, 10));
    expect(again.version).toBe(1);

    const reply = await ok<Message>(
      write(at, "anna", { files: [own[10]!] }, id),
      201,
    );
    expect((await read(at, reply.id)).files).toHaveLength(1);
    // The text may go as long as there is a file, and comes back.
    const change = (body: string, version: number) =>
      send("PATCH", messageAt(at, id), "anna", { body, version });
    await ok(change("Dazu", 1));
    await ok(change("", 2));
    expect((await read(at, id)).files).toHaveLength(10);

    async function refusedReply() {
      expect(
        (
          await ok(
            write(at, "anna", { id: randomUUID(), files: [own[0]!] }, id),
            400,
          )
        ).error.message,
      ).toBe(why);
    }
  });

  it("takes files only from whoever may write there", async () => {
    const at = await channel("open", "ben");
    const file = await upload(at, "ben");
    expect((await uploadTo(at, "cara", "a.txt", "x")).status).toBe(403);
    expect((await uploadTo(at, "guest", "a.txt", "x")).status).toBe(404);
    const hidden = await channel("private");
    const refusal = async (id: string) =>
      (await uploadTo(id, "owner", "a.txt", "x")).text();
    expect(await refusal(hidden)).toBe(await refusal(randomUUID()));
    expect(
      (await uploadTo(at, { token: tokens.anna.token }, "a.txt", "x")).status,
    ).toBe(403);
    expect((await uploadTo(at, "ben", "a/b.txt", "x")).status).toBe(400);
    await ok(
      send("PATCH", `${CHANNELS}/${at}`, "anna", {
        ...{ archived: true, version: 1 },
      }),
    );
    expect((await uploadTo(at, "ben", "a.txt", "x")).status).toBe(409);
    await ok(write(at, "ben", { files: [file.id] }), 409);
    expect(
      sql(
        `SELECT count(*) FROM app.file_upload WHERE workspace_id = '${ws}' AND channel_id IS NOT NULL`,
      ),
    ).toBe("0");
  });

  it("answers a repeated upload once, and leaves nothing of one that breaks off", async () => {
    const at = await channel("open");
    const init = { headers: { "Idempotency-Key": randomUUID() } };
    const first = await ok(uploadTo(at, "anna", "a.txt", "Inhalt", init), 201);
    expect(
      await ok(uploadTo(at, "anna", "a.txt", "Inhalt", init), 201),
    ).toEqual(first);

    const cut = new AbortController();
    const endless = new ReadableStream<Uint8Array>({
      async pull(controller) {
        controller.enqueue(new Uint8Array(64 * 1024));
        await new Promise((resolve) => setTimeout(resolve, 20));
      },
    });
    const broken = uploadTo(at, "anna", "b.txt", endless, {
      signal: cut.signal,
    });
    const pending = () =>
      sql(`SELECT count(*) FROM app.file_upload WHERE channel_id = '${at}'`);
    await waitFor(
      async () => pending(),
      (n) => n === "1",
      20_000,
      100,
    );
    cut.abort();
    await expect(broken).rejects.toThrow();
    expect(
      await waitFor(
        async () => pending(),
        (n) => n === "0",
        20_000,
        200,
      ),
    ).toBe("0");
    expect(
      sql(`SELECT count(*) FROM app.file WHERE channel_id = '${at}'`),
    ).toBe("1");
  });
});

describe("the virus scan", () => {
  it("tells of its result with a new number of the message, and blocks for good", async () => {
    const at = await channel("open", "ben");
    const { id, file } = await sent(at, "Vertrag.txt");
    // As before its scan. The worker leaves it alone for ten minutes.
    admin(`UPDATE app.file_version SET scan_state = 'pending', scanned_at = NULL, scan_tried_at = now() WHERE file_id = '${file.id}';
UPDATE app.file SET only_for = '${ids.anna}' WHERE id = '${file.id}';`);
    const waiting = await read(at, id);
    expect(waiting.files).toMatchObject([
      { name: "Vertrag.txt", scanStatus: "pending", hasPreview: false },
    ]);
    expect((await contentOf(file.id)).status).toBe(404);
    expect((await contentOf(file.id, "anna")).status).toBe(200);

    const { changesCursor } = await ok(
      send("GET", `${messageAt(at, "")}?limit=1`, "ben"),
    );
    const news = async (after: string) =>
      ok<{ data: Message[]; nextCursor: string }>(
        send("GET", `${messageAt(at, "changes")}?after=${after}`, "ben"),
      );
    scan(file.id, "clean");
    const released = await news(changesCursor);
    expect(released.data).toMatchObject([
      { id, version: 1, files: [{ scanStatus: "clean" }] },
    ]);
    expect(released.data[0]!.revision).toBeGreaterThan(waiting.revision);
    expect((await contentOf(file.id)).status).toBe(200);
    // The same result again is no news.
    scan(file.id, "clean");
    expect((await news(released.nextCursor)).data).toEqual([]);

    scan(file.id, "blocked", "'Test'");
    expect((await news(released.nextCursor)).data).toMatchObject([
      { id, files: [{ name: "Vertrag.txt", scanStatus: "blocked" }] },
    ]);
    expect((await contentOf(file.id)).status).toBe(404);
    expect((await contentOf(file.id, "anna")).status).toBe(403);
  });

  it("blocks what is infected before anybody else gets it", async () => {
    const at = await channel("private", "ben");
    const file = await upload(at, "anna", "Rechnung.txt", EICAR);
    const { id } = await ok<Message>(
      write(at, "anna", { files: [file.id] }),
      201,
    );
    await filesScanned(ws);
    expect((await read(at, id)).files).toMatchObject([
      { name: "Rechnung.txt", scanStatus: "blocked", hasPreview: false },
    ]);
    expect((await contentOf(file.id)).status).toBe(404);
    expect((await contentOf(file.id, "anna")).status).toBe(403);
    const copy = (who: Name) =>
      send("POST", `${CHANNELS}/${at}/files/${file.id}/copy`, who, {
        projectId: place.project,
      });
    expect((await copy("anna")).status).toBe(409);
    expect((await copy("ben")).status).toBe(404);
  });
});

describe("the end of a file", () => {
  const cleanUp = async (done: () => boolean) => {
    sql("INSERT INTO app.job (type) VALUES ('files.cleanup')");
    expect(await waitFor(async () => done(), Boolean, 60_000, 200)).toBe(true);
  };

  it("comes with that of its message, for the storage as well, and spares a copy", async () => {
    const at = await channel("open", "ben");
    const { id, file } = await sent(at);
    const key = keyOf(file.id);
    const copy = await ok<{ id: string }>(
      send("POST", `${CHANNELS}/${at}/files/${file.id}/copy`, "anna", {
        ...{ projectId: place.project, folderId: folder },
      }),
      201,
    );
    const deleted = await ok<Message>(
      send("DELETE", messageAt(at, id), "anna", undefined, {
        headers: { "If-Match": "1" },
      }),
    );
    expect(deleted.files).toEqual([]);
    for (const who of ["anna", "ben"] as const) {
      expect((await contentOf(file.id, who)).status).toBe(404);
    }
    expect(rowsOf(file.id)).toBe("0");
    // Nobody is told that there was one.
    expect(
      sql(
        `SELECT (SELECT count(*) FROM app.purged WHERE id = '${file.id}') + (SELECT count(*) FROM app.audit_item WHERE object_id = '${file.id}')`,
      ),
    ).toBe("0");
    await cleanUp(() => !isStored(key));

    // The copy is a file like any other, for ben as well, who sees the project.
    expect(await ok(send("GET", `/api/v1/files/${copy.id}`, "ben"))).toEqual(
      expect.objectContaining({
        ...{ projectId: place.project, folderId: folder, version: 1 },
        ...{ name: `Datei ${run}.txt`, scanStatus: "clean" },
      }),
    );
    expect(await (await contentOf(copy.id)).text()).toBe("Inhalt");
  });

  it("comes after a day when nobody has sent it", async () => {
    const at = await channel("open");
    const spare = await upload(at);
    const young = await upload(at);
    const { file } = await sent(at);
    const key = keyOf(spare.id);
    admin(
      `UPDATE app.file SET created_at = now() - interval '25 hours' WHERE id IN ('${spare.id}', '${file.id}');`,
    );
    await cleanUp(() => rowsOf(spare.id) === "0" && !isStored(key));
    expect([rowsOf(young.id), rowsOf(file.id)]).toEqual(["1", "1"]);
    await ok(write(at, "anna", { files: [spare.id] }), 400);
  });

  it("comes with that of its channel", async () => {
    const at = await channel("private");
    const { file } = await sent(at);
    await upload(at);
    admin(
      `UPDATE app.chat_channel SET deleted_at = now() - interval '31 days' WHERE id = '${at}';`,
    );
    let steps = 0;
    while (asRole(`SELECT app.purge_chat_channel('${at}')`) === "t") {
      expect(++steps).toBeLessThan(10);
    }
    expect(rowsOf(file.id)).toBe("0");
    expect(
      sql(
        `SELECT (SELECT count(*) FROM app.chat_channel WHERE id = '${at}') + (SELECT count(*) FROM app.chat_message_file WHERE channel_id = '${at}')`,
      ),
    ).toBe("0");
  });
});

describe("a copy in a place", () => {
  it("takes the right to edit there and nothing else of the channel", async () => {
    const at = await channel("private", "ben");
    const { file } = await sent(at);
    const copy = (who: Name, body: object, init?: RequestInit) =>
      send("POST", `${CHANNELS}/${at}/files/${file.id}/copy`, who, body, init);
    const filesAt = () =>
      sql(
        `SELECT count(*) FROM app.file WHERE workspace_id = '${ws}' AND place_id IS NOT NULL`,
      );
    const before = filesAt();
    // ben only sees the project, and does not know the teamspace.
    expect((await copy("ben", { projectId: place.project })).status).toBe(403);
    expect((await copy("ben", { teamspaceId: place.teamspace })).status).toBe(
      404,
    );
    expect((await copy("anna", { teamspaceId: place.archived })).status).toBe(
      409,
    );
    for (const body of [
      {},
      { projectId: place.project, teamspaceId: place.teamspace },
      { teamspaceId: place.teamspace, folderId: folder },
    ]) {
      expect((await copy("anna", body)).status).toBe(400);
    }
    expect(filesAt()).toBe(before);
    expect(
      sql(
        `SELECT count(*) FROM app.file_upload WHERE workspace_id = '${ws}' AND created_by = '${ids.anna}'`,
      ),
    ).toBe("0");

    const init = { headers: { "Idempotency-Key": randomUUID() } };
    const made = await ok(
      copy("anna", { teamspaceId: place.teamspace }, init),
      201,
    );
    expect(Object.keys(made)).toEqual(["id"]);
    expect(
      await ok(copy("anna", { teamspaceId: place.teamspace }, init), 201),
    ).toEqual(made);
    expect(filesAt()).toBe(String(Number(before) + 1));
  });
});

describe("in the channel of a project", () => {
  it("a file goes into the folder of the place with its message, and stays there", async () => {
    const project = randomUUID();
    const role = (key: string) =>
      `(SELECT id FROM app.role WHERE workspace_id IS NULL AND key = '${key}')`;
    admin(`INSERT INTO app.project (id, workspace_id, name) VALUES ('${project}', '${ws}', 'Keller');
INSERT INTO app.place_member (place_id, workspace_id, kind, user_id, role_id) VALUES
  ('${project}', '${ws}', 'project', '${ids.anna}', ${role("project_editor")}),
  ('${project}', '${ws}', 'project', '${ids.ben}', ${role("project_viewer")}),
  ('${project}', '${ws}', 'project', '${ids.guest}', ${role("project_commenter")});`);
    const turned = await ok(
      send("PUT", `/api/v1/projects/${project}/chat-channel`, "owner", {
        enabled: true,
      }),
    );
    const at = turned.channel.id as string;
    const infoOf = (id: string, who: Name) =>
      send("GET", `/api/v1/files/${id}`, who);
    expect((await uploadTo(at, "ben", "a.txt", "x")).status).toBe(403);

    // Until it is sent, it lies in no place and only the guest knows of it.
    const file = await upload(at, "guest", "Regal.txt", "Eiche");
    await filesScanned(ws);
    expect((await contentOf(file.id, "anna")).status).toBe(404);
    expect((await infoOf(file.id, "guest")).status).toBe(404);
    const message = await ok<Message>(
      write(at, "guest", { files: [file.id] }),
      201,
    );
    const inPlace = await ok(infoOf(file.id, "ben"));
    expect(inPlace).toMatchObject({ projectId: project, name: "Regal.txt" });
    const folders = () =>
      sql(
        `SELECT string_agg(name || ' ' || id, ',') FROM app.file_folder WHERE place_id = '${project}'`,
      );
    expect(folders()).toBe(`Chat ${inPlace.folderId}`);
    expect((await read(at, message.id)).files).toMatchObject([
      { id: file.id, name: "Regal.txt", scanStatus: "clean" },
    ]);
    expect(await (await contentOf(file.id)).text()).toBe("Eiche");
    expect((await contentOf(file.id, "cara")).status).toBe(404);
    // The place is told of a new file, and the audit log of no move.
    expect(
      sql(`SELECT (SELECT count(*) FROM app.change c WHERE c.object_id IN ('${file.id}', '${inPlace.folderId}') AND c.kind = 'upsert')
                || ' ' || (SELECT count(*) FROM app.audit_item i WHERE i.object_id = '${file.id}')
                || ' ' || (SELECT count(*) FROM app.search_entry e WHERE e.object_id = '${file.id}')`),
    ).toBe("2 0 1");

    // The next one, in a thread, takes the same folder. Its message says that it waits for the scan.
    const next = await upload(at, "anna", "Plan.txt", "Skizze");
    await filesScanned(ws);
    admin(`UPDATE app.file_version SET scan_state = 'pending', scanned_at = NULL, scan_tried_at = now() WHERE file_id = '${next.id}';
UPDATE app.file SET only_for = '${ids.anna}' WHERE id = '${next.id}';`);
    const reply = await ok<Message>(
      write(at, "anna", { body: "Dazu", files: [next.id] }, message.id),
      201,
    );
    expect(folders()).toBe(`Chat ${inPlace.folderId}`);
    const waiting = await read(at, reply.id);
    expect(waiting.files).toMatchObject([
      { name: "Plan.txt", scanStatus: "pending" },
    ]);
    expect((await infoOf(next.id, "ben")).status).toBe(404);
    scan(next.id, "clean");
    const released = await read(at, reply.id);
    expect(released.files).toMatchObject([{ scanStatus: "clean" }]);
    expect(released.revision).toBeGreaterThan(waiting.revision);
    expect((await infoOf(next.id, "ben")).status).toBe(200);

    // It is copied where every file is.
    await ok(
      send("POST", `${CHANNELS}/${at}/files/${next.id}/copy`, "anna", {
        projectId: place.project,
      }),
      404,
    );
    await ok(
      send("DELETE", messageAt(at, message.id), "owner", undefined, {
        headers: { "If-Match": "1" },
      }),
    );
    expect((await infoOf(file.id, "ben")).status).toBe(200);
    // In the trash of the place it is gone from the message as well.
    await send("POST", "/api/v1/files/delete", "anna", { files: [next.id] });
    expect((await read(at, reply.id)).files).toEqual([]);

    // What was never sent ends with the project.
    const spare = await upload(at, "anna");
    let steps = 0;
    while (
      sql(
        `SELECT app.purge_place_content('${project}', '${ws}', NULL, 100)`,
      ) === "t"
    ) {
      expect(++steps).toBeLessThan(20);
    }
    expect([spare.id, file.id, next.id].map(rowsOf)).toEqual(["0", "0", "0"]);
  });
});

describe("the storage", () => {
  const usage = (key: string) =>
    Number(
      asRole(
        `SELECT app.read_workspace_usage('${ws}') #>> '{storage,${key}}'`,
        "owner",
      ),
    );

  it("counts the chat for the workspace, as a sum of its own", async () => {
    const at = await channel("private");
    await upload(at, "anna", "Gross.txt", "x".repeat(5000));
    admin(`UPDATE app.auth_user SET two_factor_enabled = true WHERE id = '${ids.owner}';
INSERT INTO app.auth_two_factor (secret, backup_codes, user_id, verified) VALUES ('s', 'b', '${ids.owner}', true);
UPDATE app.workspace_usage SET calculated_at = now() - interval '61 minutes' WHERE workspace_id = '${ws}';`);
    expect(asRole(`SELECT app.refresh_workspace_usage('${ws}')`)).toBe("");
    const chat = Number(
      sql(
        `SELECT sum(v.size) FROM app.file f JOIN app.file_version v ON v.file_id = f.id WHERE f.workspace_id = '${ws}' AND f.channel_id IS NOT NULL`,
      ),
    );
    expect(chat).toBeGreaterThanOrEqual(5000);
    expect(usage("chatBytes")).toBe(chat);
    expect(usage("otherBytes")).toBe(0);
    expect(usage("totalBytes")).toBe(
      Number(
        sql(
          `SELECT sum(v.size) FROM app.file_version v WHERE v.workspace_id = '${ws}'`,
        ),
      ),
    );
    // What the limit goes by.
    expect(
      sql(
        `SELECT sum(bytes) FROM app.workspace_storage_change WHERE workspace_id = '${ws}'`,
      ),
    ).toBe(String(usage("totalBytes")));
  });

  it("takes neither a file nor a copy beyond the limit, and goes on taking text", async () => {
    const at = await channel("open", "ben");
    const { file } = await sent(at);
    admin(
      `INSERT INTO app.workspace_storage_limit (workspace_id, max_bytes) VALUES ('${ws}', 1);`,
    );
    try {
      const refused = await uploadTo(at, "anna", "a.txt", "x");
      expect(refused.status).toBe(507);
      expect(await refused.text()).toContain("storage_limit_reached");
      expect(
        (
          await send(
            "POST",
            `${CHANNELS}/${at}/files/${file.id}/copy`,
            "anna",
            { projectId: place.project },
          )
        ).status,
      ).toBe(507);
      await ok(write(at, "anna", { body: "Geht noch" }), 201);
    } finally {
      admin(
        `DELETE FROM app.workspace_storage_limit WHERE workspace_id = '${ws}';`,
      );
    }
    expect(
      sql(
        `SELECT count(*) FROM app.file_upload WHERE workspace_id = '${ws}' AND created_by = '${ids.anna}'`,
      ),
    ).toBe("0");
  });
});
