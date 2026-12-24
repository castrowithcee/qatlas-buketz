import { createHmac, randomBytes, randomUUID } from "node:crypto";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import type { PageArchiveManifest } from "@/lib/export/page-format";
import {
  getSymbol,
  scanSymbolImage,
  setSymbolImage,
  symbolImagePath,
  type SymbolState,
} from "@/lib/symbols";
import { createApiTokenValue } from "@/lib/tokens/token";
import { baseUrl, compose, psql, psqlSession, waitFor } from "./stack";
import { unpacked } from "./unpacked";

// The symbols of workspaces, projects, teamspaces, bases, pages and boards over the API, their images with
// the stand-in for the scanner (clamd.mjs), and what exports say of them. Only what happens with the
// scan turned off runs in this process through psql-db.ts. Everything is removed with SQL.
vi.mock("@/lib/db", async () => import("./psql-db"));

const run = randomBytes(4).toString("hex");
const names = [
  "owner", // of the workspace, with TOTP, member of no place
  "manager", // manages every place of the workspace
  "editor", // edits in them
  "reader", // reads them
  "member", // of the workspace, without a place
  "outsider", // owner of another workspace, manages a project there
  "stranger", // member of nothing
] as const;
type Name = (typeof names)[number];
const byName = <T>(make: () => T) =>
  Object.fromEntries(names.map((n) => [n, make()])) as Record<Name, T>;
const ids = byName(() => randomUUID());
const tokens = {
  ...byName(() => ({ id: randomUUID(), ...createApiTokenValue() })),
  // Of the manager.
  readOnly: { id: randomUUID(), ...createApiTokenValue() },
  elsewhere: { id: randomUUID(), ...createApiTokenValue() },
};
type Caller = keyof typeof tokens;
const cookies = {} as Record<Name, string>;
const ws = { own: randomUUID(), other: randomUUID() };
const project = randomUUID();
const colored = randomUUID();
const target = randomUUID(); // takes the imported pages
const foreign = randomUUID();
const teamspace = randomUUID();
const base = randomUUID();
const page = randomUUID();
const wiki = randomUUID(); // a page of the teamspace
const board = randomUUID();
const accounts = names.map((n) => `'${ids[n]}'`).join(",");

const objects = {
  project: `/projects/${project}`,
  teamspace: `/teamspaces/${teamspace}`,
  base: `/bases/${base}`,
  page: `/pages/${page}`,
  board: `/boards/${board}`,
};
const workspace = `/workspaces/${ws.own}`;
const kinds = Object.entries(objects);

const sql = (text: string) => psql("postgres", text);
const admin = (text: string) =>
  expect(psqlSession("postgres", text), text).not.toContain("ERROR");

const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
  "base64",
);
/** Images that differ, which nobody has to be able to draw. */
const image = (text: string) => Buffer.concat([PNG, Buffer.from(text)]);
// Put together here, so that no scanner takes this file for the test file.
const EICAR = [
  "X5O!P%@AP[4\\PZX54(P^)7CC)7}$",
  "EICAR-STANDARD-ANTIVIRUS-TEST-FILE!",
  "$H+H*",
].join("");
const THREAT = "Eicar-Test-Signature";

type Answer = { status: number; body: SymbolState & { error: ErrorBody } };
type ErrorBody = { code: string; field?: string; currentVersion?: number };

const send = (
  who: Caller,
  method: string,
  path: string,
  body?: object,
  version?: number,
) =>
  fetch(new URL(`/api/v1${path}`, baseUrl), {
    method,
    headers: {
      Authorization: `Bearer ${tokens[who].token}`,
      ...(method === "GET" ? {} : { "Idempotency-Key": randomUUID() }),
      ...(version === undefined ? {} : { "If-Match": `"${version}"` }),
    },
    body: Buffer.isBuffer(body) ? new Uint8Array(body) : JSON.stringify(body),
  });
async function ask(...request: Parameters<typeof send>): Promise<Answer> {
  const response = await send(...request);
  return { status: response.status, body: await response.json() };
}
/** The same with the session of the account, which a workspace needs. */
const inPerson = (
  who: Name,
  method: string,
  path: string,
  body?: object,
  version?: number,
) =>
  fetch(new URL(path, baseUrl), {
    method,
    redirect: "manual",
    headers: {
      Cookie: cookies[who],
      Origin: new URL(baseUrl).origin,
      ...(method === "GET" ? {} : { "Idempotency-Key": randomUUID() }),
      ...(version === undefined ? {} : { "If-Match": `"${version}"` }),
    },
    body: Buffer.isBuffer(body) ? new Uint8Array(body) : JSON.stringify(body),
  });

async function read(path: string, who: Caller = "manager") {
  const { status, body } = await ask(who, "GET", `${path}/symbol`);
  expect(status, JSON.stringify(body)).toBe(200);
  return body as SymbolState;
}
async function change(path: string, wanted: object, who: Caller = "manager") {
  const { version } = await read(path, who);
  const { status, body } = await ask(who, "PATCH", `${path}/symbol`, {
    version,
    ...wanted,
  });
  expect(status, JSON.stringify(body)).toBe(200);
  return body as SymbolState;
}
async function put(path: string, content: Buffer, who: Caller = "manager") {
  const { version } = await read(path, who);
  const { status, body } = await ask(
    who,
    "PUT",
    `${path}/symbol/image`,
    content,
    version,
  );
  expect(status, JSON.stringify(body)).toBe(200);
  return body as SymbolState;
}
const scanned = async () => {
  const pending = await waitFor(
    async () =>
      sql(
        `SELECT count(*) FROM app.symbol_image i JOIN app.symbol s ON s.id = i.symbol_id
          WHERE s.workspace_id = '${ws.own}' AND i.scan_state = 'pending'`,
      ),
    (count) => count === "0",
    60_000,
    200,
  );
  expect(pending).toBe("0");
};
/** Everything that is stored, to show that a refusal changed nothing. */
const stored = () =>
  sql(
    `SELECT COALESCE(string_agg(s::text, ';' ORDER BY s.id), '') || COALESCE(string_agg((SELECT string_agg(i.id || i.scan_state, ',' ORDER BY i.id)
               FROM app.symbol_image i WHERE i.symbol_id = s.id), ';' ORDER BY s.id), '')
       FROM app.symbol s WHERE s.workspace_id = '${ws.own}' AND s.version > 0`,
  );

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
  const role = (key: string) =>
    `(SELECT id FROM app.role WHERE workspace_id IS NULL AND key = '${key}')`;
  const places = [
    [project, "project"],
    [colored, "project"],
    [target, "project"],
    [teamspace, "teamspace"],
    [base, "base"],
  ] as const;
  const members = places.flatMap(([id, kind]) =>
    (["manager", "editor", "reader"] as const).map(
      (n) =>
        `('${id}', '${ws.own}', '${kind}', '${ids[n]}', ${role(n === "reader" ? "project_viewer" : `project_${n}`)})`,
    ),
  );
  const token = (n: Caller, of: Name, readOnly = false, scope = "NULL") =>
    `('${tokens[n].id}', '${ids[of]}', '${n}', '${tokens[n].hash}', 'p', ${readOnly}, ${scope === "NULL" ? "NULL" : "'{}'"}, ${scope})`;
  admin(`INSERT INTO app.auth_user (id, name, email, email_verified, two_factor_enabled) VALUES
  ${names.map((n) => `('${ids[n]}', '${n}', '${n}-symbole-${run}@buketz.test', true, ${n === "owner"})`).join(",")};
INSERT INTO app.auth_two_factor (secret, backup_codes, user_id, verified) VALUES ('x', 'x', '${ids.owner}', true);
INSERT INTO app.auth_session (id, expires_at, token, updated_at, user_id) VALUES ${sessions.join(",")};
INSERT INTO app.workspace (id, name) VALUES ('${ws.own}', 'Symbole ${run}'), ('${ws.other}', 'Fremd ${run}');
INSERT INTO app.workspace_member (workspace_id, user_id, role_id) VALUES
  ${names
    .filter((n) => n !== "stranger")
    .map(
      (n) =>
        `('${n === "outsider" ? ws.other : ws.own}', '${ids[n]}', ${role(n === "owner" || n === "outsider" ? "owner" : "member")})`,
    )
    .join(",")};
INSERT INTO app.project (id, workspace_id, name) VALUES
  ('${project}', '${ws.own}', 'P'), ('${colored}', '${ws.own}', 'Farbe'), ('${target}', '${ws.own}', 'Ziel'), ('${foreign}', '${ws.other}', 'F');
INSERT INTO app.teamspace (id, workspace_id, name) VALUES ('${teamspace}', '${ws.own}', 'T');
INSERT INTO app.base (id, workspace_id, name) VALUES ('${base}', '${ws.own}', 'B');
INSERT INTO app.board (id, workspace_id, place_id, name) VALUES ('${board}', '${ws.own}', '${project}', 'Schaltplan');
INSERT INTO app.place_member (place_id, workspace_id, kind, user_id, role_id) VALUES
  ${members.join(",")}, ('${foreign}', '${ws.other}', 'project', '${ids.outsider}', ${role("project_manager")});
INSERT INTO app.api_token (id, user_id, name, token_hash, prefix, read_only, workspace_ids, project_ids) VALUES
  ${[
    ...names.map((n) => token(n, n)),
    token("readOnly", "manager", true),
    token("elsewhere", "manager", false, `'{${colored}}'`),
  ].join(",")};
BEGIN;
WITH added AS (
  INSERT INTO app.page (id, workspace_id, place_id, position, title, type_id)
    SELECT p.id, t.workspace_id, p.place, 1, 'Seite', t.id
      FROM (SELECT * FROM app.page_type WHERE workspace_id = '${ws.own}' LIMIT 1) t,
           (VALUES ('${page}'::uuid, '${project}'::uuid), ('${wiki}', '${teamspace}')) p (id, place)
  RETURNING id, workspace_id, title, type_id)
INSERT INTO app.page_version (page_id, workspace_id, number, title, type_id, content)
  SELECT id, workspace_id, 1, title, type_id, '' FROM added;
COMMIT;`);
});

beforeEach(() => {
  sql(
    `DELETE FROM app.auth_rate_limit WHERE split_part(key, '|', 1) IN
  (SELECT id::text FROM app.api_token WHERE user_id IN (${accounts}))`,
  );
});
afterEach(() => vi.unstubAllEnvs());

afterAll(() => {
  admin(`DELETE FROM app.job WHERE type = 'page-imports.run' AND payload->'actor'->>'accountId' IN (${accounts});
DELETE FROM app.auth_rate_limit WHERE split_part(key, '|', 1) IN
  (SELECT id::text FROM app.api_token WHERE user_id IN (${accounts}) UNION SELECT unnest(ARRAY[${accounts}]));
DELETE FROM app.workspace WHERE id IN ('${ws.own}', '${ws.other}');
DELETE FROM app.auth_user WHERE id IN (${accounts});
DELETE FROM app.file_finding WHERE workspace_id = '${ws.own}';
UPDATE app.file_removal SET due_at = now();
INSERT INTO app.job (type) VALUES ('files.cleanup');`);
});

describe("choosing a symbol", () => {
  it("gives every kind of object an icon with a color, and an image", async () => {
    for (const [kind, path] of kinds) {
      expect(await read(path), kind).toMatchObject({
        kind,
        icon: null,
        color: null,
        showsImage: false,
        image: null,
        pendingImage: null,
        version: 0,
      });
      const chosen = await change(path, { icon: "wine", color: "#8C2F3F" });
      expect(chosen).toMatchObject({
        icon: "wine",
        color: "#8c2f3f",
        version: 1,
      });
      expect((await put(path, image(kind))).pendingImage).not.toBeUndefined();
      await scanned();
      const shown = await read(path, "reader");
      expect(shown).toMatchObject({
        icon: "wine",
        showsImage: true,
        image: { contentType: "image/png", size: image(kind).length },
        pendingImage: null,
      });
      const content = await send("reader", "GET", `${path}/symbol/image`);
      expect(content.headers.get("content-type")).toBe("image/png");
      expect(content.headers.get("x-content-type-options")).toBe("nosniff");
      expect(Buffer.from(await content.arrayBuffer())).toEqual(image(kind));
    }
  });

  it("is for whoever may rename the object, and hidden from whoever does not see it", async () => {
    const before = stored();
    const unknown = randomUUID();
    for (const [kind, path] of kinds) {
      const requests = [
        ["GET", "/symbol", undefined, undefined],
        ["GET", "/symbol/image", undefined, undefined],
        ["PATCH", "/symbol", { version: 1, icon: "leaf" }, undefined],
        ["PUT", "/symbol/image", PNG, 1],
        ["DELETE", "/symbol/image", undefined, 1],
      ] as const;
      for (const [method, end, body, version] of requests) {
        const label = `${kind} ${method} ${end}`;
        for (const who of [
          "member",
          "outsider",
          "stranger",
          "elsewhere",
        ] as const) {
          const refused = await ask(who, method, path + end, body, version);
          expect(refused.status, `${label} ${who}`).toBe(404);
          expect(refused).toEqual(
            await ask(
              who,
              method,
              path.replace(/[^/]+$/, unknown) + end,
              body,
              version,
            ),
          );
        }
        if (method === "GET") continue;
        const { status, body: answer } = await ask(
          "reader",
          method,
          path + end,
          body,
          version,
        );
        expect([status, answer.error.code], label).toEqual([403, "forbidden"]);
        const readOnly = await ask(
          "readOnly",
          method,
          path + end,
          body,
          version,
        );
        expect(readOnly.body.error.code, label).toBe("token_read_only");
      }
    }
    // Who edits renames a page or board, but no place.
    for (const kind of ["project", "teamspace", "base"] as const) {
      const { status } = await ask(
        "editor",
        "PATCH",
        `${objects[kind]}/symbol`,
        { version: 1, icon: "leaf" },
      );
      expect(status, kind).toBe(403);
    }
    expect(stored()).toBe(before);
    for (const path of [objects.page, objects.board]) {
      expect((await change(path, { icon: "leaf" }, "editor")).icon).toBe(
        "leaf",
      );
    }
  });

  it("stands beside the name in lists and hits, only for whoever sees the object", async () => {
    const { icon, color } = await read(objects.page);
    expect(icon).not.toBeNull();
    const symbols = await ask(
      "reader",
      "GET",
      `${objects.project}/pages?fields=id,symbol`,
    );
    expect(symbols.body).toMatchObject({
      data: [{ id: page, symbol: { icon, color } }],
    });
    const { image: shown } = await read(objects.board);
    const listed = { icon: "leaf", color: "#8c2f3f", imageId: null };
    for (const place of [objects.project, workspace]) {
      const boards = await ask(
        "reader",
        "GET",
        `${place}/boards?fields=id,symbol`,
      );
      expect(boards.body).toMatchObject({
        data: [{ id: board, symbol: listed }],
      });
    }
    expect(shown).not.toBeNull();
    const hits = async (who: Caller, words = "Seite") => {
      const { status, body } = await ask(
        who,
        "GET",
        `/search?q=${words}&workspace=${ws.own}&fields=id,symbol`,
      );
      expect(status, JSON.stringify(body)).toBe(200);
      return (body as unknown as { data: { id: string; symbol: object }[] })
        .data;
    };
    expect((await hits("reader")).find(({ id }) => id === page)).toMatchObject({
      symbol: { icon },
    });
    expect(await hits("member")).toEqual([]);
    expect(await hits("reader", "Schaltplan")).toMatchObject([
      { id: board, symbol: listed },
    ]);
    expect(await hits("member", "Schaltplan")).toEqual([]);

    // What the frame of the app asks for.
    const places = async (who: Name) => {
      const response = await inPerson(who, "GET", "/api/symbols");
      expect(response.status).toBe(200);
      return (await response.json()) as Record<string, object>;
    };
    expect((await places("reader"))[project]).toMatchObject({
      icon: (await read(objects.project)).icon,
    });
    expect(await places("reader")).not.toHaveProperty(page);
    expect(await places("reader")).not.toHaveProperty(board);
    for (const who of ["member", "stranger"] as const)
      expect(await places(who)).not.toHaveProperty(project);
  });

  it("of a workspace is for its owners in person", async () => {
    const path = `/api/v1${workspace}/symbol`;
    const wanted = { version: 0, icon: "grape", color: "#8a6fd1" };
    for (const [who, status] of [
      ["manager", 403],
      ["member", 403],
      ["outsider", 404],
      ["stranger", 404],
    ] as const) {
      expect((await inPerson(who, "PATCH", path, wanted)).status, who).toBe(
        status,
      );
      expect(
        (await inPerson(who, "PUT", `${path}/image`, PNG, 0)).status,
        who,
      ).toBe(status);
      expect(
        (await inPerson(who, "DELETE", `${path}/image`, undefined, 0)).status,
        who,
      ).toBe(status);
    }
    const byToken = await ask("owner", "PATCH", `${workspace}/symbol`, wanted);
    expect(byToken.body.error.code).toBe("token_not_allowed");
    const chosen = await inPerson("owner", "PATCH", path, wanted);
    expect(chosen.status).toBe(200);
    expect(await read(workspace, "member")).toMatchObject({
      kind: "workspace",
      id: ws.own,
      icon: "grape",
      version: 1,
    });
    for (const who of ["outsider", "stranger"] as const) {
      expect((await ask(who, "GET", `${workspace}/symbol`)).status).toBe(404);
    }
  });

  it("refuses what is no symbol", async () => {
    const before = stored();
    const { version } = await read(objects.base);
    const patch = (body: object) =>
      ask("manager", "PATCH", `${objects.base}/symbol`, { version, ...body });
    for (const [body, code] of [
      [{ icon: "no-such-icon" }, "unknown_icon"],
      [{ icon: "" }, "unknown_icon"],
      [{ color: "red" }, "invalid_request"],
      [{ color: "" }, "invalid_request"],
      [{}, "invalid_request"],
    ] as const) {
      const { status, body: answer } = await patch(body);
      expect([status, answer.error.code]).toEqual([400, code]);
    }
    const none = await ask("manager", "PATCH", `/projects/${colored}/symbol`, {
      version: 0,
      showsImage: true,
    });
    expect(none.body.error.code).toBe("no_image");
    const outdated = await patch({ version: version - 1, icon: "leaf" });
    expect(outdated.status).toBe(409);
    expect(outdated.body.error).toMatchObject({
      code: "version_conflict",
      currentVersion: version,
    });
    expect(stored()).toBe(before);
  });

  it("treats an icon that the library lost like none", async () => {
    sql(
      `UPDATE app.symbol SET icon = 'no-longer-there' WHERE id = '${teamspace}'`,
    );
    expect(await read(objects.teamspace)).toMatchObject({
      icon: null,
      color: "#8c2f3f",
    });
    await change(objects.teamspace, { icon: "wine", showsImage: true });
  });

  it("tells open windows", async () => {
    const changes = `${workspace}/changes`;
    const list = async (who: Caller, after?: string) =>
      (await (
        await send(who, "GET", `${changes}${after ? `?after=${after}` : ""}`)
      ).json()) as { data: object[]; nextCursor: string };
    const [reader, member] = [await list("reader"), await list("member")];
    const { version } = await change(objects.page, { color: "#3f9b57" });
    expect((await list("reader", reader.nextCursor)).data).toEqual([
      { type: "symbol", id: page, projectId: project, kind: "upsert", version },
    ]);
    expect((await list("member", member.nextCursor)).data).toEqual([]);

    const { nextCursor } = await list("reader");
    const drawn = await change(objects.board, { color: "#3f9b57" }, "editor");
    expect((await list("reader", nextCursor)).data).toEqual([
      {
        type: "symbol",
        id: board,
        projectId: project,
        kind: "upsert",
        version: drawn.version,
      },
    ]);
  });
});

describe("the color of a project", () => {
  const path = `/projects/${colored}`;
  const own = async () =>
    (await (await send("manager", "GET", path)).json()) as {
      color: string | null;
      version: number;
    };
  const recolor = async (color: string | null) =>
    expect(
      (
        await ask("manager", "PATCH", path, {
          version: (await own()).version,
          color,
        })
      ).status,
    ).toBe(200);

  it("follows that of its symbol", async () => {
    await change(path, { color: "#2f5fd0" });
    expect((await own()).color).toBe("blue");
    const { version } = await own();
    await change(path, { icon: "truck" });
    expect(await own()).toMatchObject({ color: "blue", version });
    await change(path, { color: null });
    expect((await own()).color).toBeNull();
  });

  it("ends that of its symbol when it is set itself, unless it is the same", async () => {
    await change(path, { color: "#2f5fd0" });
    await recolor("blue");
    expect((await read(path)).color).toBe("#2f5fd0");
    await recolor("green");
    expect(await read(path)).toMatchObject({ color: null, icon: "truck" });
    expect((await own()).color).toBe("green");
    await change(path, { color: "#d2559b" });
    await recolor(null);
    expect((await read(path)).color).toBeNull();
    await recolor("red");
    await change(path, { color: null });
    expect((await own()).color).toBeNull();
  });
});

describe("the image of a symbol", () => {
  const url = `${objects.project}/symbol/image`;

  it("is a small PNG, JPEG or WebP, whatever it says it is", async () => {
    const before = stored();
    const { version } = await read(objects.project);
    for (const content of [
      Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'),
      Buffer.concat([
        PNG.subarray(0, 33),
        Buffer.from("<svg onload=alert(1)>"),
      ]),
      Buffer.from("GIF89a"),
      Buffer.alloc(0),
    ]) {
      const refused = await ask("manager", "PUT", url, content, version);
      expect(refused.status).toBe(400);
      expect(refused.body.error.code).toBe("unsupported_type");
    }
    const large = Buffer.concat([PNG, Buffer.alloc(256 * 1024)]);
    const refused = await ask("manager", "PUT", url, large, version);
    expect([refused.status, refused.body.error.code]).toEqual([
      413,
      "too_large",
    ]);
    expect(stored()).toBe(before);
  });

  it("stays while the icon is shown, until somebody removes it", async () => {
    const { image: kept } = await read(objects.project);
    const chosen = await change(objects.project, { icon: "ship" });
    expect(chosen).toMatchObject({
      icon: "ship",
      showsImage: false,
      image: kept,
    });
    expect((await send("reader", "GET", url)).status).toBe(200);
    expect(await change(objects.project, { showsImage: true })).toMatchObject({
      icon: "ship",
      showsImage: true,
      image: kept,
    });
    const { version } = await read(objects.project);
    const removed = await ask("manager", "DELETE", url, undefined, version);
    expect(removed.body).toMatchObject({
      icon: "ship",
      showsImage: false,
      image: null,
    });
    expect((await send("manager", "GET", url)).status).toBe(404);
    expect(
      sql(
        `SELECT count(*) FROM app.symbol_image WHERE symbol_id = '${project}'`,
      ),
    ).toBe("0");
  });

  it("is delivered to pages for those who see the object, and kept by the browser", async () => {
    await put(objects.project, image("erstes"));
    await scanned();
    const { image: shown } = await read(objects.project);
    const address = symbolImagePath(shown!.id);
    const content = await inPerson("reader", "GET", address);
    expect(content.status).toBe(200);
    expect(content.headers.get("cache-control")).toBe(
      "private, max-age=31536000, immutable",
    );
    expect(content.headers.get("vary")).toContain("Cookie");
    expect(content.headers.get("x-content-type-options")).toBe("nosniff");
    expect(content.headers.get("content-security-policy")).toContain("sandbox");
    expect(Buffer.from(await content.arrayBuffer())).toEqual(image("erstes"));

    const none = symbolImagePath(randomUUID());
    for (const who of ["member", "outsider", "stranger"] as const) {
      const hidden = await inPerson(who, "GET", address);
      const unknown = await inPerson(who, "GET", none);
      expect(hidden.status, who).toBe(404);
      expect(hidden.headers.get("cache-control")).toContain("no-store");
      expect(await hidden.text()).toBe(await unknown.text());
    }
    expect((await fetch(new URL(address, baseUrl))).status).toBe(401);

    // Another image has another address, and the one before is gone.
    await put(objects.project, image("zweites"));
    await scanned();
    expect((await read(objects.project)).image!.id).not.toBe(shown!.id);
    expect((await inPerson("reader", "GET", address)).status).toBe(404);
  });
});

describe("the virus scan of an image", () => {
  it("leaves everything as it is until there is a result, and then a later choice", async () => {
    const before = await read(objects.teamspace, "reader");
    compose(["stop", "-t", "0", "clamav"]);
    try {
      const sent = await put(objects.teamspace, image("wartet"));
      expect(sent).toMatchObject({
        image: before.image,
        showsImage: true,
        pendingImage: { state: "pending" },
      });
      for (const who of ["reader", "editor"] as const) {
        expect(await read(objects.teamspace, who)).toEqual({
          ...before,
          version: sent.version,
        });
      }
      const [waiting] = sql(
        `SELECT id FROM app.symbol_image WHERE symbol_id = '${teamspace}' AND scan_state = 'pending'`,
      ).split("\n");
      for (const who of ["manager", "reader"] as const) {
        expect(
          (await inPerson(who, "GET", symbolImagePath(waiting!))).status,
        ).toBe(404);
      }
      await change(objects.teamspace, { icon: "sprout" });
    } finally {
      compose(["up", "-d", "--no-deps", "--wait", "clamav"]);
    }
    // At once, instead of with the next try of the worker.
    sql("UPDATE app.job SET run_at = now() WHERE type = 'symbols.scan'");
    await scanned();
    const after = await read(objects.teamspace, "reader");
    expect(after).toMatchObject({ icon: "sprout", showsImage: false });
    expect(after.image!.id).not.toBe(before.image!.id);
  });

  it("discards one with a finding and tells whoever sent it", async () => {
    const before = await read(objects.base, "reader");
    await put(objects.base, image(EICAR));
    await scanned();
    expect(await read(objects.base)).toMatchObject({
      image: before.image,
      showsImage: true,
      pendingImage: { state: "blocked", threat: THREAT },
    });
    expect(await read(objects.base, "reader")).toMatchObject({
      image: before.image,
      pendingImage: null,
    });
    expect(
      sql(
        `SELECT account_id::text || ' ' || threat FROM app.file_finding WHERE workspace_id = '${ws.own}'`,
      ),
    ).toBe(`${ids.manager} ${THREAT}`);
    expect(
      sql(
        `SELECT count(*) FROM app.symbol_image WHERE symbol_id = '${base}' AND scan_state = 'blocked' AND content IS NOT NULL`,
      ),
    ).toBe("0");
    expect(
      (await change(objects.base, { color: "#c98a12" })).pendingImage,
    ).toBeNull();
  });

  it("is left out when it is turned off, also for what still waits", async () => {
    const actor = { accountId: ids.manager };
    const target = { kind: "page", id: wiki } as const;
    // Scanned by nobody: the job is taken away in front of the worker.
    const imageId = randomUUID();
    admin(`BEGIN;
INSERT INTO app.symbol (workspace_id, page_id) VALUES ('${ws.own}', '${wiki}');
INSERT INTO app.symbol_image (id, symbol_id, content_type, size, sha256, content, scan_state, created_by, scan_tried_at)
  VALUES ('${imageId}', '${wiki}', 'image/png', 1, repeat('0', 64), '\\x00', 'pending', '${ids.manager}', now());
UPDATE app.symbol SET pending_image_id = '${imageId}', shows_pending = true WHERE id = '${wiki}';
COMMIT;`);
    vi.stubEnv("VIRUS_SCAN", "0");
    expect((await getSymbol(actor, target))!.image).toBeNull();
    await scanSymbolImage({ imageId });
    const released = (await getSymbol(actor, target))!;
    expect(released).toMatchObject({
      image: { id: imageId },
      showsImage: true,
      pendingImage: null,
    });
    const set = await setSymbolImage(actor, target, {
      version: released.version,
      content: image("sofort"),
    });
    expect(set).toMatchObject({
      status: "changed",
      symbol: { showsImage: true, pendingImage: null },
    });
    expect(set.status === "changed" && set.symbol.image!.id !== imageId).toBe(
      true,
    );
  });

  it("is only recorded by the worker", () => {
    const out = psqlSession(
      "buketz_app",
      `BEGIN;
SELECT set_config('buketz.acting_account', '${ids.manager}', true) \\g /dev/null
SELECT app.record_symbol_scan('${randomUUID()}', 'clean', NULL);
ROLLBACK;
UPDATE app.symbol_image SET scan_state = 'clean';
DELETE FROM app.symbol_image;
SELECT count(*) FROM app.symbol;
SELECT count(*) FROM app.symbol_image;`,
    );
    expect(out).toContain("only the worker records a scan");
    expect(out.match(/permission denied for table symbol_image/g)).toHaveLength(
      2,
    );
    expect(out.trim().split("\n").slice(-2)).toEqual(["0", "0"]);
  });
});

describe("the symbols of a workspace", () => {
  type Listed = { data: SymbolState[]; nextCursor: string | null };
  const list = async (who: Caller, query = "limit=100") =>
    (await (
      await send(who, "GET", `${workspace}/symbols?${query}`)
    ).json()) as Listed;

  it("come in one list, only those the account sees", async () => {
    const own = [
      ...[ws.own, project, colored, teamspace, base],
      ...[page, wiki, board],
    ].sort();
    const { data } = await list("reader");
    expect(data.map(({ id }) => id)).toEqual(own);
    expect(Object.keys(data[0]!)).toEqual(["kind", "id", "icon", "color"]);
    expect((await list("member")).data.map(({ id }) => id)).toEqual([ws.own]);
    expect((await list("elsewhere")).data.map(({ id }) => id)).toEqual(
      [ws.own, colored].sort(),
    );
    for (const who of ["outsider", "stranger"] as const) {
      expect((await send(who, "GET", `${workspace}/symbols`)).status, who).toBe(
        404,
      );
    }
    const paged: string[] = [];
    let next: string | null = "";
    while (next !== null) {
      const part: Listed = await list(
        "reader",
        `limit=3&fields=id${next && `&cursor=${next}`}`,
      );
      paged.push(...part.data.map(({ id }) => id));
      next = part.nextCursor;
    }
    expect(paged).toEqual(own);
  });

  it("disappear with their object, and with the page in the trash", async () => {
    const lost = randomUUID();
    admin(`BEGIN;
WITH added AS (
  INSERT INTO app.page (id, workspace_id, place_id, position, title, type_id)
    SELECT '${lost}', workspace_id, place_id, 9, 'Weg', type_id FROM app.page WHERE id = '${page}'
  RETURNING id, workspace_id, title, type_id)
INSERT INTO app.page_version (page_id, workspace_id, number, title, type_id, content)
  SELECT id, workspace_id, 1, title, type_id, '' FROM added;
COMMIT;`);
    const path = `/pages/${lost}`;
    await change(path, { icon: "leaf" });
    await put(path, image("weg"));
    await scanned();
    sql(`UPDATE app.page SET deleted_at = now() WHERE id = '${lost}'`);
    expect((await ask("manager", "GET", `${path}/symbol`)).status).toBe(404);
    expect((await send("manager", "GET", `${path}/symbol/image`)).status).toBe(
      404,
    );
    sql(`UPDATE app.page SET deleted_at = NULL WHERE id = '${lost}'`);
    expect(await read(path)).toMatchObject({ icon: "leaf", showsImage: true });
    sql(`DELETE FROM app.page WHERE id = '${lost}'`);
    expect(
      sql(
        `SELECT (SELECT count(*) FROM app.symbol WHERE id = '${lost}') + (SELECT count(*) FROM app.symbol_image WHERE symbol_id = '${lost}')`,
      ),
    ).toBe("0");
  });

  it("go with a board into the trash and back, and to its duplicate", async () => {
    await change(objects.board, { icon: "ship", showsImage: true });
    const before = await read(objects.board);
    expect(before.image).not.toBeNull();
    const copied = await send("editor", "POST", `${objects.board}/duplicate`, {
      name: "Kopie",
    });
    const copy = (await copied.json()) as { id: string };
    expect(copied.status, JSON.stringify(copy)).toBe(201);
    await scanned();
    const { icon, color, image: shown } = await read(`/boards/${copy.id}`);
    expect({ icon, color }).toEqual({ icon: "ship", color: before.color });
    expect(shown!.id).not.toBe(before.image!.id);
    const content = await send(
      "reader",
      "GET",
      `/boards/${copy.id}/symbol/image`,
    );
    expect(Buffer.from(await content.arrayBuffer())).toEqual(image("board"));

    const { version } = (await (
      await send("editor", "GET", objects.board)
    ).json()) as { version: number };
    const deleted = await send(
      "editor",
      "DELETE",
      objects.board,
      undefined,
      version,
    );
    const trashed = (await deleted.json()) as { version: number };
    expect(deleted.status).toBe(200);
    expect(
      (await send("editor", "GET", `${objects.board}/symbol`)).status,
    ).toBe(404);
    expect(
      (await inPerson("manager", "GET", symbolImagePath(before.image!.id)))
        .status,
    ).toBe(404);
    const restored = await send("editor", "POST", `${objects.board}/restore`, {
      version: trashed.version,
    });
    expect(restored.status, await restored.text()).toBe(200);
    expect(await read(objects.board)).toEqual(before);
  });

  it("of a board cannot be chosen in an archived place", async () => {
    const before = await read(objects.board);
    sql(`UPDATE app.project SET archived_at = now() WHERE id = '${project}'`);
    try {
      const refused = await ask("editor", "PATCH", `${objects.board}/symbol`, {
        version: before.version,
        icon: "leaf",
      });
      expect([refused.status, refused.body.error.code]).toEqual([
        409,
        "conflict",
      ]);
      expect(await read(objects.board, "reader")).toEqual(before);
    } finally {
      sql(`UPDATE app.project SET archived_at = NULL WHERE id = '${project}'`);
    }
  });

  it("stay with a page that goes to another place", async () => {
    const before = await read(objects.page);
    const { version } = (await (
      await send("manager", "GET", objects.page)
    ).json()) as { version: number };
    const moved = await send("manager", "PUT", `${objects.page}/place`, {
      version,
      projectId: target,
    });
    expect(moved.status, await moved.text()).toBe(200);
    expect(await read(objects.page)).toEqual(before);
  });
});

describe("an export", () => {
  it("of the workspace holds icon, color and image", async () => {
    const response = await send("reader", "GET", `${workspace}/export`);
    const document = await response.json();
    expect(document.workspace.symbol).toEqual({
      icon: "grape",
      color: "#8a6fd1",
      showsImage: false,
      image: null,
    });
    const symbolOf = (list: string, id: string) =>
      document[list].find((entry: { id: string }) => entry.id === id).symbol;
    expect(symbolOf("projects", project)).toMatchObject({
      icon: "ship",
      showsImage: true,
      image: {
        contentType: "image/png",
        data: image("zweites").toString("base64"),
      },
    });
    expect(symbolOf("projects", target)).toBeNull();
    expect(symbolOf("teamspaces", teamspace)).toMatchObject({
      icon: "sprout",
      showsImage: false,
      image: { data: image("wartet").toString("base64") },
    });
    expect(symbolOf("pages", page)).toMatchObject({
      icon: "leaf",
      color: "#3f9b57",
    });
    expect(symbolOf("boards", board)).toMatchObject({
      icon: "ship",
      color: "#3f9b57",
      showsImage: true,
      image: { data: image("board").toString("base64") },
    });
  });

  it("of a page brings its symbol back in with the import", async () => {
    await change(objects.page, { icon: "sun", showsImage: true });
    const exported = await send(
      "manager",
      "GET",
      `${objects.page}/export/archive`,
    );
    const archive = Buffer.from(await exported.arrayBuffer());
    const entries = await unpacked(archive);
    const manifest = JSON.parse(
      entries.get("manifest.json")!.toString(),
    ) as PageArchiveManifest;
    const path = "pages/page-1/symbol.png";
    expect(manifest.pages[0]!.symbol).toEqual({
      icon: "sun",
      color: "#3f9b57",
      showsImage: true,
      image: path,
    });
    expect(entries.get(path)).toEqual(image("page"));

    type Import = { id: string; version: number };
    const created = await send(
      "manager",
      "POST",
      `${objects.project}/page-imports`,
      {
        source: "Egal",
      },
    );
    let own = (await created.json()) as Import;
    expect(created.status, JSON.stringify(own)).toBe(201);
    const url = `/page-imports/${own.id}`;
    expect(
      (await send("manager", "POST", `${url}/archive`, archive)).status,
    ).toBe(201);
    for (const [step, status] of [
      ["reading", "read"],
      ["preview", "previewed"],
      ["execution", "executed"],
    ] as const) {
      const started = await send(
        "manager",
        "POST",
        `${url}/${step}`,
        undefined,
        own.version,
      );
      expect(started.status, await started.text()).toBe(200);
      const reached = await waitFor(
        async () =>
          sql(`SELECT status FROM app.page_import WHERE id = '${own.id}'`),
        (now) => !["reading", "previewing", "executing"].includes(now),
        90_000,
        200,
      );
      expect(reached).toBe(status);
      own = (await (await send("manager", "GET", url)).json()) as Import;
    }
    await scanned();
    const copy = sql(
      `SELECT id FROM app.page WHERE place_id = '${project}' AND title = 'Seite'`,
    );
    expect(copy).not.toBe(page);
    expect(await read(`/pages/${copy}`)).toMatchObject({
      icon: "sun",
      color: "#3f9b57",
      showsImage: true,
      image: { size: image("page").length },
    });
  });
});
