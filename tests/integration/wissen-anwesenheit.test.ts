import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import * as Y from "yjs";
import { openClient, type TestClient } from "@/collab/test-client";
import type {
  CollabMessage,
  CollabPresence,
} from "@/lib/pages/collab-protocol";
import { FRAGMENT } from "@/lib/pages/collab/state";
import { createApiTokenValue } from "@/lib/tokens/token";
import { baseUrl, compose, psqlSession, waitFor } from "./stack";

// Who is on a page and what an agent changes there, as the connections of the service collab get to
// see it. Everything is created and removed with SQL.
const run = randomBytes(4).toString("hex");
const names = [
  "anna", // edits the project and sees its history
  "ben", // the same
  "agent", // the same, over the API
  "reader", // reads the project, without its history
] as const;
type Name = (typeof names)[number];
const byName = <T>(make: (n: Name) => T) =>
  Object.fromEntries(names.map((n) => [n, make(n)])) as Record<Name, T>;
const ids = byName(() => randomUUID());
const sessions = byName(() => randomBytes(24).toString("hex"));
const token = createApiTokenValue();
const tokenName = `Nachtlauf ${run}`;
const workspace = randomUUID();
const project = randomUUID();
const type = randomUUID();
const userList = names.map((n) => `'${ids[n]}'`).join(",");

let secret: string;
const cookieOf = (who: Name) => {
  const value = sessions[who];
  const signature = createHmac("sha256", secret).update(value).digest("base64");
  return `buketz.session_token=${encodeURIComponent(`${value}.${signature}`)}`;
};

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
async function until(what: string, done: () => boolean, seconds = 30) {
  const met = await waitFor(async () => done(), Boolean, seconds * 1_000, 25);
  expect(met, `${what} within ${seconds} seconds`).toBe(true);
}
/** Has the page open and keeps everything the service sends, as bytes and as messages. */
async function watching(page: string, who: Name) {
  const client = openClient(baseUrl, page, {
    Origin: new URL(baseUrl).origin,
    Cookie: cookieOf(who),
  });
  clients.push(client);
  const raw: Buffer[] = [];
  const messages: CollabMessage[] = [];
  client.provider.on(
    "message",
    ({ message }: { message: { data: Uint8Array } }) =>
      raw.push(Buffer.from(message.data)),
  );
  client.provider.on("stateless", ({ payload }: { payload: string }) =>
    messages.push(JSON.parse(payload) as CollabMessage),
  );
  await until(`${who} has the page open`, client.isSaved);
  /** All names by key that it was told. */
  const known = () =>
    Object.assign(
      {},
      ...messages.map((it) => (it.type === "names" ? it.names : {})),
    ) as Record<string, string>;
  const others = () =>
    [...client.provider.awareness!.getStates()]
      .filter(([id]) => id !== client.provider.document.clientID)
      .map(([, state]) => state as CollabPresence);
  const agent = () => messages.filter((it) => it.type === "agent");
  return { ...client, raw, messages, known, others, agent };
}
const blockIds = ({ provider }: TestClient) =>
  provider.document
    .getXmlFragment(FRAGMENT)
    .toArray()
    .map((block) => (block as Y.XmlElement).getAttribute("id"));
/** Neither the names nor the account IDs of anybody, in any message. */
function expectNothingPersonal(raw: Buffer[]) {
  const sent = Buffer.concat(raw).toString("utf8");
  for (const it of [...Object.values(ids), tokenName, "Name "]) {
    expect(sent).not.toContain(it);
  }
}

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
  const out = psqlSession(
    "postgres",
    `INSERT INTO app.auth_user (id, name, email, email_verified) VALUES
  ${names.map((n) => `('${ids[n]}', 'Name ${n}', '${n}-anwesenheit-${run}@buketz.test', true)`).join(",")};
INSERT INTO app.auth_session (id, expires_at, token, updated_at, user_id) VALUES
  ${names.map((n) => `('${randomUUID()}', now() + interval '1 hour', '${sessions[n]}', now(), '${ids[n]}')`).join(",")};
INSERT INTO app.workspace (id, name) VALUES ('${workspace}', 'Anwesenheit ${run}');
INSERT INTO app.workspace_member (workspace_id, user_id, role_id) VALUES
  ${names.map((n) => `('${workspace}', '${ids[n]}', ${role("member")})`).join(",")};
INSERT INTO app.project (id, workspace_id, name) VALUES ('${project}', '${workspace}', 'P');
INSERT INTO app.place_member (place_id, workspace_id, kind, user_id, role_id) VALUES
  ${names.map((n) => `('${project}', '${workspace}', 'project', '${ids[n]}', ${role(n === "reader" ? "project_viewer" : "project_editor")})`).join(",")};
INSERT INTO app.page_type (id, workspace_id, name, position) VALUES ('${type}', '${workspace}', 'Plan', 2);
INSERT INTO app.api_token (user_id, name, token_hash, prefix) VALUES ('${ids.agent}', '${tokenName}', '${token.hash}', 'x');`,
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

describe("who is on an open page", () => {
  it("is named only to who may see the history", async () => {
    const page = await create("Text");
    const anna = await watching(page, "anna");
    const reader = await watching(page, "reader");
    const ben = await watching(page, "ben");
    for (const client of [anna, reader, ben]) {
      client.provider.awareness!.setLocalStateField("cursor", null);
    }
    await until("everybody is there", () =>
      [anna, reader, ben].every((it) => it.others().length === 2),
    );
    await until("anna has the names", () =>
      Object.values(anna.known()).includes("Name ben"),
    );
    expect(Object.values(anna.known()).toSorted()).toEqual([
      "Name ben",
      "Name reader",
    ]);
    const keys = reader.others().map(({ user }) => user.key);
    expect(keys.map((key) => anna.known()[key])).toContain("Name ben");
    expect(reader.messages).toEqual([]);
    expectNothingPersonal(reader.raw);
  });

  it("is not changed by a name or key that a browser claims", async () => {
    const page = await create("Text");
    const anna = await watching(page, "anna");
    const ben = await watching(page, "ben");
    anna.provider.awareness!.setLocalStateField("cursor", null);
    await until("anna is there", () => ben.others().length === 1);
    const { user } = ben.others()[0]!;
    anna.provider.awareness!.setLocalState({
      user: { key: "forged", color: "#000000", kind: "agent" },
      name: "Chefin",
    });
    ben.provider.awareness!.setLocalStateField("name", "Chefin");
    // What anna types next arrives after what she claimed.
    anna.text.insert(0, "!");
    await until("the change arrives", () => ben.text.toString() === "!Text");
    expect(ben.others()).toEqual([{ user, cursor: null }]);
    expect(Buffer.concat(ben.raw).toString("utf8")).not.toContain("Chefin");
    expect(ben.known()[user.key]).toBe("Name anna");
  });

  it("learns what an agent changes, and only those blocks", async () => {
    const page = await create("Eins\n\nZwei");
    const anna = await watching(page, "anna");
    const reader = await watching(page, "reader");
    const before = blockIds(anna);
    await append(page, "Drei");
    await until("both are told", () =>
      [anna, reader].every((it) => it.agent().length > 0),
    );
    await until("the block is there", () => blockIds(anna).length === 3);
    const added = blockIds(anna).filter((id) => !before.includes(id));
    expect(anna.agent()).toEqual([
      {
        type: "agent",
        blocks: added,
        by: { tokenName, name: "Name agent" },
      },
    ]);
    expect(reader.agent()).toEqual([
      { type: "agent", blocks: added, by: null },
    ]);
    expectNothingPersonal(reader.raw);
  });
});
