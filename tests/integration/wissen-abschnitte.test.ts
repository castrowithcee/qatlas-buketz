import { randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApiTokenValue } from "@/lib/tokens/token";
import { baseUrl, psql, psqlSession } from "./stack";

// Sections of a page: outline, reading and replacing one, inserting, and who may do which.
const run = randomBytes(4).toString("hex");
const names = [
  "anna", // manages the project
  "ben", // edits the project
  "reader", // reads the project
  "outsider", // manages a project in another workspace
  "stranger", // account without any workspace
] as const;
type Name = (typeof names)[number];
const byName = <T>(make: (n: Name) => T) =>
  Object.fromEntries(names.map((n) => [n, make(n)])) as Record<Name, T>;
const ids = byName(() => randomUUID());
const tokens = byName(() => createApiTokenValue());
const ws = { own: randomUUID(), other: randomUUID() };
const project = randomUUID();
const foreign = randomUUID();
const type = randomUUID();

const CONTENT = `Vorab

# Gleich

erster

## Unter

zweiter

# Gleich

dritter
`;

type Heading = { id: string; level: number; text: string };
type Written = {
  revision: number;
  blocks: { id: string; type: string; change: string }[];
  merged: string[];
};
type Block = { type: string; attrs?: { id: string }; content?: Block[] };

const send = (
  method: "GET" | "POST" | "PUT",
  url: string,
  who: Name = "anna",
  body?: string,
  revision?: number,
) =>
  fetch(new URL(url, baseUrl), {
    method,
    headers: {
      Authorization: `Bearer ${tokens[who].token}`,
      ...(body !== undefined && {
        "Content-Type": "text/markdown",
        "Idempotency-Key": randomUUID(),
      }),
      ...(revision !== undefined && { "If-Match": `"${revision}"` }),
    },
    body,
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
const contentUrl = (page: string, query = "") =>
  `/api/v1/pages/${page}/content${query}`;
const outlineUrl = (page: string, query = "") =>
  `/api/v1/pages/${page}/outline${query}`;

async function create(content = CONTENT) {
  const response = await fetch(
    new URL(`/api/v1/projects/${project}/pages`, baseUrl),
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${tokens.anna.token}`,
        "Content-Type": "application/json",
        "Idempotency-Key": randomUUID(),
      },
      body: JSON.stringify({ title: "Seite", type, content }),
    },
  );
  const { id } = await ok<{ id: string }>(response, 201);
  const outline = await send("GET", outlineUrl(id));
  const revision = Number(outline.headers.get("etag")!.slice(1, -1));
  const { data } = await ok<{ data: Heading[] }>(outline);
  return { id, revision, headings: data };
}
async function read(page: string, section?: string, who?: Name) {
  const query = section === undefined ? "" : `?section=${section}`;
  const response = await send("GET", contentUrl(page, query), who);
  expect(response.status).toBe(200);
  return response.text();
}
const blocksOf = async (page: string) =>
  (await ok<Block>(await send("GET", contentUrl(page, "?format=json"))))
    .content!;
const put = (
  page: string,
  section: string,
  revision: number,
  content: string,
  who?: Name,
) =>
  send("PUT", contentUrl(page, `?section=${section}`), who, content, revision);
const insert = (
  page: string,
  position: string,
  revision: number,
  content: string,
  who?: Name,
) =>
  send(
    "POST",
    contentUrl(page, `?position=${position}`),
    who,
    content,
    revision,
  );

beforeAll(() => {
  const role = (key: string) =>
    `(SELECT id FROM app.role WHERE workspace_id IS NULL AND key = '${key}')`;
  const at = (place: string, n: Name, key: string, workspace = ws.own) =>
    `('${place}', '${workspace}', 'project', '${ids[n]}', ${role(`project_${key}`)})`;
  const out = psqlSession(
    "postgres",
    `INSERT INTO app.auth_user (id, name, email, email_verified) VALUES
  ${names.map((n) => `('${ids[n]}', 'Name ${n}', '${n}-abschnitt-${run}@buketz.test', true)`).join(",")};
INSERT INTO app.workspace (id, name) VALUES ('${ws.own}', 'Abschnitt 1 ${run}'), ('${ws.other}', 'Abschnitt 2 ${run}');
INSERT INTO app.workspace_member (workspace_id, user_id, role_id) VALUES
  ${(["anna", "ben", "reader"] as const).map((n) => `('${ws.own}', '${ids[n]}', ${role("member")})`).join(",")},
  ('${ws.other}', '${ids.outsider}', ${role("member")});
INSERT INTO app.project (id, workspace_id, name) VALUES
  ('${project}', '${ws.own}', 'P'), ('${foreign}', '${ws.other}', 'F');
INSERT INTO app.place_member (place_id, workspace_id, kind, user_id, role_id) VALUES
  ${[
    at(project, "anna", "manager"),
    at(project, "ben", "editor"),
    at(project, "reader", "viewer"),
    at(foreign, "outsider", "manager", ws.other),
  ].join(",")};
INSERT INTO app.page_type (id, workspace_id, name, position) VALUES ('${type}', '${ws.own}', 'Plan', 2);
INSERT INTO app.api_token (user_id, name, token_hash, prefix) VALUES
  ${names.map((n) => `('${ids[n]}', 'abschnitt ${run}', '${tokens[n].hash}', 'x')`).join(",")};`,
  );
  expect(out).not.toContain("ERROR");
});

afterAll(() => {
  psql(
    "postgres",
    `DELETE FROM app.workspace WHERE id IN ('${ws.own}', '${ws.other}');
DELETE FROM app.auth_user WHERE id IN (${names.map((n) => `'${ids[n]}'`).join(",")})`,
  );
});

describe("sections of a page", () => {
  it("are listed in the outline and read one by one", async () => {
    const { id, headings } = await create();
    expect(headings.map(({ level, text }) => [level, text])).toEqual([
      [1, "Gleich"],
      [2, "Unter"],
      [1, "Gleich"],
    ]);
    expect(headings[0]!.id).not.toBe(headings[2]!.id);
    expect(await read(id, "start")).toBe("Vorab\n");
    expect(await read(id, headings[0]!.id)).toBe(
      "# Gleich\n\nerster\n\n## Unter\n\nzweiter\n",
    );
    expect(await read(id, headings[2]!.id)).toBe("# Gleich\n\ndritter\n");
    const toon = await send("GET", outlineUrl(id, "?format=toon"));
    expect(toon.headers.get("content-type")).toContain("text/toon");
  });

  it("are replaced without a change to the other blocks and keep their address", async () => {
    const { id, revision, headings } = await create();
    const before = await blocksOf(id);
    const section = headings[1]!.id;
    const written = await ok<Written>(
      await put(id, section, revision, "## Neu benannt\n\nanders\n"),
    );
    expect(written.revision).toBe(revision + 1);
    expect(await read(id, section)).toBe("## Neu benannt\n\nanders\n");
    const now = await blocksOf(id);
    for (const index of [0, 1, 2, 5, 6]) {
      expect(now[index]).toEqual(before[index]);
    }
  });

  it("are changed by two at the same time without a conflict", async () => {
    const { id, revision, headings } = await create();
    await ok(
      await put(id, headings[1]!.id, revision, "## Unter\n\nvon anna\n"),
    );
    const second = await ok<Written>(
      await put(id, headings[2]!.id, revision, "# Gleich\n\nvon ben\n", "ben"),
    );
    expect(second.merged).toEqual([]);
    const text = await read(id);
    expect(text).toContain("von anna");
    expect(text).toContain("von ben");
  });

  it("take content at either end and behind a block, on an older revision too", async () => {
    const { id, revision, headings } = await create();
    await ok(await insert(id, "end", revision, "Schluss\n"));
    await ok(await insert(id, "start", revision, "Anfang\n"));
    await ok(await insert(id, headings[1]!.id, revision, "Dazwischen\n"));
    const text = await read(id);
    expect(text.startsWith("Anfang\n\nVorab")).toBe(true);
    expect(text).toContain("## Unter\n\nDazwischen\n\nzweiter");
    expect(text.endsWith("Schluss\n")).toBe(true);
  });

  it("refuse an insertion behind a block that is deleted meanwhile", async () => {
    const { id, revision, headings } = await create();
    const last = (await blocksOf(id)).at(-1)!.attrs!.id;
    await ok(await put(id, headings[2]!.id, revision, "# Gleich\n"));
    const error = await refusal(
      await insert(id, last, revision, "zu spät\n"),
      409,
      "block_conflict",
    );
    expect(error.blocks).toEqual([last]);
  });

  it("know only their own page", async () => {
    const own = await create();
    const other = await create();
    const theirs = other.headings[0]!.id;
    await refusal(
      await send("GET", contentUrl(own.id, `?section=${theirs}`)),
      404,
      "not_found",
    );
    await refusal(
      await put(own.id, theirs, own.revision, "weg\n"),
      404,
      "not_found",
    );
    await refusal(
      await insert(own.id, theirs, own.revision, "weg\n"),
      409,
      "block_conflict",
    );
    expect(await read(own.id)).toBe(CONTENT);
  });

  it("can be changed by editors only and are hidden from everybody outside", async () => {
    const { id, revision, headings } = await create();
    const section = headings[0]!.id;
    await ok(await send("GET", outlineUrl(id), "reader"));
    expect(await read(id, section, "reader")).toContain("erster");
    await refusal(
      await put(id, section, revision, "weg\n", "reader"),
      403,
      "forbidden",
    );
    await refusal(
      await insert(id, "end", revision, "weg\n", "reader"),
      403,
      "forbidden",
    );
    for (const who of ["outsider", "stranger"] as const) {
      for (const response of [
        await send("GET", outlineUrl(id), who),
        await send("GET", contentUrl(id, `?section=${section}`), who),
        await put(id, section, revision, "weg\n", who),
        await insert(id, "end", revision, "weg\n", who),
      ]) {
        await refusal(response, 404, "not_found");
      }
    }
    expect(await read(id)).toBe(CONTENT);
  });
});
