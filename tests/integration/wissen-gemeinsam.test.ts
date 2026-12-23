import { execFile } from "node:child_process";
import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { promisify } from "node:util";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { openClient, type TestClient } from "@/collab/test-client";
import { COLLAB_CLOSE, collabPath } from "@/lib/pages/collab-protocol";
import { FRAGMENT } from "@/lib/pages/collab/state";
import { createApiTokenValue } from "@/lib/tokens/token";
import { baseUrl, compose, psql, psqlSession, waitFor } from "./stack";

// Several people and an agent on the same page: the people over the connections of the service
// collab, the agent over the API. Everything is created and removed with SQL.
const run = randomBytes(4).toString("hex");
const names = [
  "anna", // edits the project
  "ben", // edits the project
  "agent", // edits the project, over the API
  "reader", // reads the project
  "outsider", // member of the workspace, but not of the project
  // Edit the project, until each of them loses that in another way.
  "removed",
  "reduced",
  "grouped", // through a group
  "leaving",
  "expiring",
] as const;
type Name = (typeof names)[number];
const byName = <T>(make: (n: Name) => T) =>
  Object.fromEntries(names.map((n) => [n, make(n)])) as Record<Name, T>;
const ids = byName(() => randomUUID());
const sessions = {
  ...byName(() => randomBytes(24).toString("hex")),
  expired: randomBytes(24).toString("hex"), // of anna
};
const token = createApiTokenValue();
const workspace = randomUUID();
const project = randomUUID();
const type = randomUUID();
const group = randomUUID();
const userList = names.map((n) => `'${ids[n]}'`).join(",");

let secret: string;
const cookieOf = (who: keyof typeof sessions) => {
  const value = sessions[who];
  const signature = createHmac("sha256", secret).update(value).digest("base64");
  return `buketz.session_token=${encodeURIComponent(`${value}.${signature}`)}`;
};
const origin = new URL(baseUrl).origin;

const api = (
  method: string,
  path: string,
  body?: string | object,
  headers: Record<string, string> = {},
) =>
  fetch(new URL(`/api/v1${path}`, baseUrl), {
    method,
    headers: {
      Authorization: `Bearer ${token.token}`,
      // No keep-alive, see oberflaeche-konten.test.ts.
      Connection: "close",
      ...(body !== undefined && {
        "Content-Type":
          typeof body === "string" ? "text/markdown" : "application/json",
        "Idempotency-Key": randomUUID(),
      }),
      ...headers,
    },
    body: typeof body === "object" ? JSON.stringify(body) : body,
  });
async function create(content: string): Promise<string> {
  const page = { title: "Gemeinsam", type, content };
  const response = await api("POST", `/projects/${project}/pages`, page);
  const { id, ...rest } = (await response.json()) as { id: string };
  expect(response.status, JSON.stringify(rest)).toBe(201);
  return id;
}
async function read(page: string) {
  const response = await api("GET", `/pages/${page}/content`);
  expect(response.status).toBe(200);
  return {
    text: await response.text(),
    etag: response.headers.get("etag")!,
  };
}
/** Adds a paragraph at the end, based on what is stored when it is called. */
async function append(page: string, paragraph: string) {
  const { text, etag } = await read(page);
  const content = `${text}\n\n${paragraph}\n`;
  const headers = { "If-Match": etag };
  const path = `/pages/${page}/content`;
  const response = await api("PUT", path, content, headers);
  expect(response.status, await response.text()).toBe(200);
}

const clients: TestClient[] = [];
function open(
  page: string,
  headers: Record<string, string>,
  format?: string,
): TestClient {
  const client = openClient(
    baseUrl,
    page,
    { Origin: origin, ...headers },
    format,
  );
  clients.push(client);
  return client;
}
async function until(
  what: string,
  done: () => boolean | Promise<boolean>,
  seconds = 30,
) {
  const met = await waitFor(async () => done(), Boolean, seconds * 1_000, 25);
  expect(met, `${what} within ${seconds} seconds`).toBe(true);
}
async function editing(page: string, who: Name) {
  const client = open(page, { Cookie: cookieOf(who) });
  await until(`${who} has the page open`, client.isSaved);
  return client;
}
const xmlOf = ({ provider }: TestClient) =>
  provider.document.getXmlFragment(FRAGMENT).toString();
/** The text of all blocks, without their IDs. */
const all = (client: TestClient) => xmlOf(client).replace(/<[^>]*>/g, " ");
const pause = (ms: number) => new Promise((done) => setTimeout(done, ms));

const role = (key: string) =>
  `(SELECT id FROM app.role WHERE workspace_id IS NULL AND key = '${key}')`;

beforeAll(() => {
  secret = compose([
    "exec",
    "-T",
    "app",
    "printenv",
    "BETTER_AUTH_SECRET",
  ]).trim();
  const session = (who: keyof typeof sessions, account: Name, ends: string) =>
    `('${randomUUID()}', now() + interval '${ends}', '${sessions[who]}', now(), '${ids[account]}')`;
  const out = psqlSession(
    "postgres",
    `INSERT INTO app.auth_user (id, name, email, email_verified) VALUES
  ${names.map((n) => `('${ids[n]}', 'Name ${n}', '${n}-gemeinsam-${run}@buketz.test', true)`).join(",")};
INSERT INTO app.auth_session (id, expires_at, token, updated_at, user_id) VALUES
  ${[
    ...names.map((n) => session(n, n, "1 hour")),
    session("expired", "anna", "-1 minute"),
  ].join(",")};
INSERT INTO app.workspace (id, name) VALUES ('${workspace}', 'Gemeinsam ${run}');
INSERT INTO app.workspace_member (workspace_id, user_id, role_id) VALUES
  ${names.map((n) => `('${workspace}', '${ids[n]}', ${role("member")})`).join(",")};
INSERT INTO app.project (id, workspace_id, name) VALUES ('${project}', '${workspace}', 'P');
INSERT INTO app.place_member (place_id, workspace_id, kind, user_id, role_id) VALUES
  ${(
    [
      ["anna", "editor"],
      ["ben", "editor"],
      ["agent", "editor"],
      ["reader", "viewer"],
      ["removed", "editor"],
      ["reduced", "editor"],
      ["leaving", "editor"],
      ["expiring", "editor"],
    ] as const
  )
    .map(
      ([n, key]) =>
        `('${project}', '${workspace}', 'project', '${ids[n]}', ${role(`project_${key}`)})`,
    )
    .join(",")};
INSERT INTO app.account_group (id, workspace_id, name) VALUES ('${group}', '${workspace}', 'G');
INSERT INTO app.place_group (place_id, workspace_id, kind, group_id, role_id)
  VALUES ('${project}', '${workspace}', 'project', '${group}', ${role("project_editor")});
INSERT INTO app.account_group_member (group_id, workspace_id, user_id)
  VALUES ('${group}', '${workspace}', '${ids.grouped}');
INSERT INTO app.page_type (id, workspace_id, name, position) VALUES ('${type}', '${workspace}', 'Plan', 2);
INSERT INTO app.api_token (user_id, name, token_hash, prefix) VALUES ('${ids.agent}', 'gemeinsam ${run}', '${token.hash}', 'x');`,
  );
  expect(out).not.toContain("ERROR");
});

afterEach(() => {
  for (const client of clients.splice(0)) client.destroy();
});

afterAll(() => {
  const out = psqlSession(
    "postgres",
    `DELETE FROM app.auth_rate_limit WHERE key LIKE '%|/api/v1' AND split_part(key, '|', 1) IN
  (SELECT id::text FROM app.api_token WHERE user_id IN (${userList}));
DELETE FROM app.job WHERE key IN (SELECT id::text FROM app.page WHERE workspace_id = '${workspace}');
DELETE FROM app.workspace WHERE id = '${workspace}';
DELETE FROM app.auth_user WHERE id IN (${userList});`,
  );
  expect(out).toBe("");
});

describe("a page that several have open", () => {
  it("keeps what two people and an agent write at the same time", async () => {
    const page = await create("Start");
    const [anna, ben, reader] = await Promise.all([
      editing(page, "anna"),
      editing(page, "ben"),
      editing(page, "reader"),
    ]);
    const write = async ({ text }: TestClient, letter: string) => {
      for (let n = 0; n < 40; n++) {
        text.insert(text.length, letter);
        await pause(20);
      }
    };
    const agent = async () => {
      for (let n = 0; n < 4; n++) await append(page, `Absatz ${n}`);
    };
    await Promise.all([write(anna, "x"), write(ben, "y"), agent()]);
    const isComplete = (text: string) =>
      text.split("x").length === 41 &&
      text.split("y").length === 41 &&
      [0, 1, 2, 3].every((n) => text.split(`Absatz ${n}`).length === 2);
    await until("everybody has everything", () =>
      [anna, ben, reader].every((client) => isComplete(all(client))),
    );
    await until("it is all saved", () => anna.isSaved() && ben.isSaved());
    expect(new Set([anna, ben, reader].map(xmlOf)).size).toBe(1);
    expect(isComplete((await read(page)).text)).toBe(true);
    // In the log each change has the name of who made it, without a gap.
    expect(
      psql(
        "postgres",
        `SELECT count(DISTINCT c.created_by) || ' ' || (count(*) = max(h.revision))
  FROM app.page_change c JOIN app.page_head h USING (page_id) WHERE c.page_id = '${page}'`,
      ),
    ).toBe("3 true");
  });

  it("opens a page that still holds its Markdown, and stores that first", async () => {
    const page = randomUUID();
    const out = psqlSession(
      "postgres",
      `BEGIN;
INSERT INTO app.page (id, workspace_id, place_id, position, title, type_id, created_by)
  VALUES ('${page}', '${workspace}', '${project}', 1, 'Alt', '${type}', '${ids.anna}');
INSERT INTO app.page_version (page_id, workspace_id, number, title, type_id, content, created_by)
  VALUES ('${page}', '${workspace}', 1, 'Alt', '${type}', 'alter Text', '${ids.anna}');
COMMIT;`,
    );
    expect(out).not.toContain("ERROR");
    const anna = await editing(page, "anna");
    anna.text.insert(0, "ganz ");
    await until("it is saved", anna.isSaved);
    expect((await read(page)).text.trim()).toBe("ganz alter Text");
    expect(
      psql(
        "postgres",
        `SELECT revision || ' ' || state_revision FROM app.page_head WHERE page_id = '${page}'`,
      ),
    ).toBe("1 0");
  });

  it("takes nothing from who may only read", async () => {
    const page = await create("Text");
    const [reader, anna] = await Promise.all([
      editing(page, "reader"),
      editing(page, "anna"),
    ]);
    expect(reader.provider.authorizedScope).toBe("readonly");
    reader.text.insert(0, "q");
    anna.text.insert(4, "!");
    await until("the change of anna arrives", () =>
      all(reader).includes("Text!"),
    );
    // The same change once more, as a part of the whole document.
    reader.socket.webSocket!.close();
    await until("the reader is back", () => reader.closed.length > 0);
    await until("the reader has the page", () => reader.provider.isSynced);
    expect(reader.provider.hasUnsyncedChanges).toBe(true);
    expect((await read(page)).text.trim()).toBe("Text!");
    expect(all(anna)).not.toContain("q");
  });

  it("refuses who does not belong there", async () => {
    const page = await create("Text");
    const refused = async (
      headers: Record<string, string>,
      close: object,
      format?: string,
      id = page,
    ) => {
      const client = open(id, headers, format);
      await until("it is refused", () => client.closed.length > 0);
      expect(client.closed).toEqual([close]);
      expect(xmlOf(client)).toBe("");
    };
    const Cookie = cookieOf("anna");
    await refused({}, COLLAB_CLOSE.unauthenticated);
    await refused(
      { Cookie: cookieOf("expired") },
      COLLAB_CLOSE.unauthenticated,
    );
    const Authorization = `Bearer ${token.token}`;
    await refused({ Authorization }, COLLAB_CLOSE.unauthenticated);
    await refused({ Cookie }, COLLAB_CLOSE.format, token.token);
    await refused({ Cookie }, COLLAB_CLOSE.format, "0");
    await refused({ Cookie: cookieOf("outsider") }, COLLAB_CLOSE.notFound);
    await refused({ Cookie }, COLLAB_CLOSE.notFound, undefined, randomUUID());

    for (const Origin of ["https://other.test", ""]) {
      const url = baseUrl.replace(/^http/, "ws") + collabPath(page);
      const headers = { Cookie, ...(Origin && { Origin }) };
      const socket = new WebSocket(url, { headers } as never);
      const answer = await new Promise((done) => {
        socket.onopen = () => done("open");
        socket.onerror = () => done("refused");
      });
      expect(answer, Origin).toBe("refused");
    }
  });
});

describe("a right that ends while the page is open", () => {
  it.each([
    [
      "removed",
      "membership in the workspace",
      `DELETE FROM app.workspace_member WHERE user_id = '${ids.removed}'`,
      COLLAB_CLOSE.notFound,
    ],
    [
      "grouped",
      "membership in the group",
      `DELETE FROM app.account_group_member WHERE user_id = '${ids.grouped}'`,
      COLLAB_CLOSE.notFound,
    ],
    [
      "leaving",
      "session",
      `DELETE FROM app.auth_session WHERE user_id = '${ids.leaving}'`,
      COLLAB_CLOSE.unauthenticated,
    ],
  ] as const)("ends the connection of %s with the %s", async (...way) => {
    const [who, , sql, close] = way;
    const page = await create("Text");
    const [client, anna] = await Promise.all([
      editing(page, who),
      editing(page, "anna"),
    ]);
    psql("postgres", sql);
    await until("the connection ends", () => client.closed.length > 0, 1);
    expect(client.closed).toEqual([close]);
    await append(page, "Absatz vom Agenten");
    await until("others go on", () => all(anna).includes("Agenten"));
    expect(all(client)).not.toContain("Agenten");
    expect(anna.closed).toEqual([]);
  });

  it("leaves reading to who may no longer edit", async () => {
    const page = await create("Text");
    const [reduced, anna] = await Promise.all([
      editing(page, "reduced"),
      editing(page, "anna"),
    ]);
    const { provider } = reduced;
    expect(provider.authorizedScope).toBe("read-write");
    psql(
      "postgres",
      `UPDATE app.place_member SET role_id = ${role("project_viewer")} WHERE user_id = '${ids.reduced}'`,
    );
    await until(
      "it only reads",
      () => provider.authorizedScope === "readonly",
      1,
    );
    reduced.text.insert(0, "q");
    anna.text.insert(4, "!");
    await until("the change of anna arrives", () =>
      all(reduced).includes("Text!"),
    );
    expect((await read(page)).text.trim()).toBe("Text!");
    expect(reduced.closed).toEqual([]);
  });

  it("ends every connection to a page that goes to the trash", async () => {
    const page = await create("Text");
    const anna = await editing(page, "anna");
    const response = await api("DELETE", `/pages/${page}`, undefined, {
      "If-Match": '"1"',
      "Idempotency-Key": randomUUID(),
    });
    expect(response.status, await response.text()).toBe(200);
    await until("the connection ends", () => anna.closed.length > 0, 1);
    expect(anna.closed).toEqual([COLLAB_CLOSE.notFound]);
  });

  // The one way without a trigger.
  it("ends the connection of a session that expires", async () => {
    const page = await create("Text");
    const client = await editing(page, "expiring");
    psql(
      "postgres",
      `UPDATE app.auth_session SET expires_at = now() - interval '1 second' WHERE user_id = '${ids.expiring}'`,
    );
    await until("the connection ends", () => client.closed.length > 0);
    expect(client.closed).toEqual([COLLAB_CLOSE.unauthenticated]);
  });
});

describe("a service that stops", () => {
  const container = () => compose(["ps", "-aq", "collab"]).trim();
  // Not with compose() of the stack, the people go on writing meanwhile.
  const docker = (...args: string[]) => promisify(execFile)("docker", args);

  it("loses nothing it has confirmed when it is killed while people write", async () => {
    const page = await create("Start");
    const [anna, ben] = await Promise.all([
      editing(page, "anna"),
      editing(page, "ben"),
    ]);
    let written = 0;
    let confirmed = 0;
    // Counts what waits for a confirmation, which come in the order of the changes.
    anna.provider.on("unsyncedChanges", ({ number }: { number: number }) => {
      confirmed = Math.max(confirmed, written - number);
    });
    let isRunning = false;
    const writing = (async () => {
      for (let n = 0; !isRunning || n < 30; n++) {
        written++;
        anna.text.insert(anna.text.length, "x");
        ben.text.insert(0, "y");
        await pause(50);
      }
    })();
    await until("the first changes are confirmed", () => confirmed > 5);
    const id = container();
    await docker("kill", id);
    await until("the connections are gone", () => anna.closed.length > 0);
    const promised = confirmed;
    const { text } = await read(page);
    expect(text.split("x").length - 1).toBeGreaterThanOrEqual(promised);
    await docker("start", id);
    isRunning = true;
    await writing;
    await until("it is all saved", () => anna.isSaved() && ben.isSaved());
    const { text: after } = await read(page);
    expect(after.split("x").length - 1).toBe(written);
    expect(after.split("y").length - 1).toBe(written);
  });

  it("lets agents write meanwhile and joins that later", async () => {
    const page = await create("Text");
    const anna = await editing(page, "anna");
    const id = container();
    await docker("stop", "-t", "9", id);
    try {
      await until("the connection is gone", () => anna.closed.length > 0);
      // It says so itself, only then the browser comes back.
      expect(anna.closed[0]).toEqual(COLLAB_CLOSE.restart);
      anna.text.insert(4, " von Anna");
      await append(page, "Absatz vom Agenten");
      expect(all(anna)).not.toContain("Agenten");
    } finally {
      await docker("start", id);
    }
    await until("both are there", () => all(anna).includes("Agenten"));
    await until("it is saved", anna.isSaved);
    expect((await read(page)).text).toMatch(
      /^Text von Anna\n+Absatz vom Agenten\s*$/,
    );
  });

  it("reads on after it lost the database for a moment", async () => {
    const page = await create("Text");
    const anna = await editing(page, "anna");
    expect(
      Number(
        psql(
          "postgres",
          `SELECT count(pg_terminate_backend(pid)) FROM pg_stat_activity WHERE query LIKE 'LISTEN "buketz_pages"%'`,
        ),
      ),
    ).toBeGreaterThan(0);
    await append(page, "Absatz vom Agenten");
    await until("it arrives", () => all(anna).includes("Agenten"));
    expect(anna.closed).toEqual([]);
  });
});
