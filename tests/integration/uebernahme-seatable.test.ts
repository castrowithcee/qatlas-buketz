import { randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApiTokenValue } from "@/lib/tokens/token";
import expected from "../data/uebernahme-seatable/expected-import.json";
import { baseUrl, psql, psqlSession, waitFor } from "./stack";

// The example of docs/import-seatable.md, imported twice with the worker of the stack. The people are
// named like in the source, so the mapping needs no decision.
const run = randomBytes(4).toString("hex");
const ids = {
  manager: randomUUID(),
  ida: randomUUID(),
  ben: randomUUID(),
  workspace: randomUUID(),
  base: randomUUID(),
};
const userList = [ids.manager, ids.ida, ids.ben]
  .map((id) => `'${id}'`)
  .join(",");
const token = createApiTokenValue();

async function send<T>(
  method: "GET" | "POST",
  url: string,
  body?: object,
  version?: number,
): Promise<T> {
  const response = await fetch(new URL(`/api/v1${url}`, baseUrl), {
    method,
    headers: {
      Authorization: `Bearer ${token.token}`,
      // A pooled socket the server closed meanwhile fails the next request.
      Connection: "close",
      ...(method === "GET" ? {} : { "Idempotency-Key": randomUUID() }),
      ...(version === undefined ? {} : { "If-Match": `"${version}"` }),
    },
    body: body && JSON.stringify(body),
  });
  const answer = await response.json();
  expect(response.ok, JSON.stringify(answer)).toBe(true);
  return answer;
}

type Both = { source: number; base: number };
type Import = {
  id: string;
  status: string;
  version: number;
  ignored: string[] | null;
  summary: Record<string, number> | null;
  execution: Record<string, number> | null;
  reconciliation: {
    entries: Record<string, number>;
    values: Both;
    links: Both;
    exceptions: number;
    structure: object[];
  } | null;
};
type Mapped = {
  kind: string;
  source: string;
  target: string | null;
  notices: string[];
};
const reach = async (id: string, status: string) => {
  const found = await waitFor(
    () => send<Import>("GET", `/base-imports/${id}`),
    (state) => state.status === status,
    90_000,
    500,
  );
  expect(found.status).toBe(status);
  return found;
};
async function importExample() {
  const created = await send<Import>("POST", `/bases/${ids.base}/imports`, {
    format: "qatlas-one-base",
  });
  const path = `/base-imports/${created.id}`;
  await send("POST", `${path}/content`, expected);
  await send("POST", `${path}/reading`, undefined, created.version);
  const read = await reach(created.id, "read");
  const mapping = (
    await send<{ data: Mapped[] }>("GET", `${path}/mapping?limit=100`)
  ).data;
  await send("POST", `${path}/preview`, undefined, read.version);
  const previewed = await reach(created.id, "previewed");
  await send("POST", `${path}/execution`, undefined, previewed.version);
  const executed = await reach(created.id, "executed");
  return { read, mapping, previewed, executed };
}

/** What the fields lose or become: formulas, files and types that Qatlas One does not have. */
const NOTICES = {
  c010: "files",
  c011: "unknown_type",
  c012: "unknown_type",
  g002: "unknown_type",
  k004: "unknown_type",
  k005: "computed_type",
  k006: "computed_type",
  k007: "computed_type",
  k008: "computed_type",
  p006: "unknown_type",
  p007: "unknown_type",
  p008: "unknown_type",
  p009: "files",
  p010: "unknown_type",
  p014: "unknown_type",
  p015: "formula",
  p016: "formula",
};
const noticesOf = (mapping: Mapped[]) =>
  Object.fromEntries(
    mapping.flatMap(({ source, notices }) =>
      notices.length > 0 ? [[source, notices.join()]] : [],
    ),
  );

function expectComplete({ reconciliation }: Import) {
  expect(reconciliation).toMatchObject({
    entries: { source: 12, base: 12, different: 0, missing: 0 },
    exceptions: 0,
    structure: [],
  });
  expect(reconciliation!.values.base).toBe(reconciliation!.values.source);
  expect(reconciliation!.links.base).toBe(reconciliation!.links.source);
}
const count = (table: string) =>
  Number(
    psql(
      "postgres",
      `SELECT count(*) FROM app.${table} WHERE base_id = '${ids.base}'`,
    ),
  );

beforeAll(() => {
  const role = (key: string) =>
    `(SELECT id FROM app.role WHERE workspace_id IS NULL AND key = '${key}')`;
  const people = [
    [ids.manager, "manager", "project_manager"],
    [ids.ida, "sample-ida", "project_viewer"],
    [ids.ben, "sample-ben", "project_viewer"],
  ];
  const out = psqlSession(
    "postgres",
    `INSERT INTO app.auth_user (id, name, email, email_verified) VALUES
  ${people.map(([id, name]) => `('${id}', '${name}', '${name}-${run}@example.test', true)`).join(",")};
INSERT INTO app.workspace (id, name) VALUES ('${ids.workspace}', 'SeaTable ${run}');
INSERT INTO app.workspace_member (workspace_id, user_id, role_id) VALUES
  ${people.map(([id]) => `('${ids.workspace}', '${id}', ${role("member")})`).join(",")};
INSERT INTO app.base (id, workspace_id, name) VALUES ('${ids.base}', '${ids.workspace}', 'Sales');
INSERT INTO app.place_member (place_id, workspace_id, kind, user_id, role_id) VALUES
  ${people.map(([id, , key]) => `('${ids.base}', '${ids.workspace}', 'base', '${id}', ${role(key!)})`).join(",")};
INSERT INTO app.api_token (id, user_id, name, token_hash, prefix) VALUES
  ('${randomUUID()}', '${ids.manager}', 'seatable ${run}', '${token.hash}', '${token.displayPrefix}');`,
  );
  expect(out).not.toContain("ERROR");
});
afterAll(() => {
  const out = psqlSession(
    "postgres",
    `DELETE FROM app.workspace WHERE id = '${ids.workspace}';
DELETE FROM app.auth_user WHERE id IN (${userList});`,
  );
  expect(out).not.toContain("ERROR");
});

describe("the import of a base from SeaTable", () => {
  it("takes over everything of the example", async () => {
    const { read, mapping, previewed, executed } = await importExample();
    expect(read.ignored).toEqual([]);
    expect(noticesOf(mapping)).toEqual(NOTICES);
    expect(
      mapping.filter(({ kind, target }) => kind === "person" && target),
    ).toHaveLength(2);
    expect(previewed.summary).toMatchObject({ new: 12, exceptions: 0 });
    expect(executed.execution).toMatchObject({ created: 12, problems: 0 });
    expectComplete(executed);
  });

  it("changes nothing the second time", async () => {
    const counts = () =>
      ["base_table", "base_field", "base_entry", "base_entry_link"].map(count);
    const before = counts();
    const { previewed, executed } = await importExample();
    expect(previewed.summary).toMatchObject({ new: 0, same: 12 });
    expect(executed.execution).toMatchObject({
      created: 0,
      unchanged: 12,
      problems: 0,
    });
    expectComplete(executed);
    expect(counts()).toEqual(before);
  });
});
