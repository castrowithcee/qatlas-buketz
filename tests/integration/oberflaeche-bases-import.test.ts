import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { baseUrl, compose, psql, psqlSession } from "./stack";

// Who gets the pages of an import into a base. Everything is removed with SQL.
const run = randomBytes(4).toString("hex");
const names = [
  "manager",
  "editor",
  "reader",
  "guest", // member of the workspace who may not create a base
  "outsider", // admin of another workspace
  "stranger", // account without any workspace
] as const;
type Name = (typeof names)[number];
const ids = Object.fromEntries(names.map((n) => [n, randomUUID()])) as Record<
  Name,
  string
>;
const cookies = {} as Record<Name, string>;
const ws = randomUUID();
const otherWs = randomUUID();
const baseId = randomUUID();
const table = randomUUID();
const bases = `/workspaces/${ws}/bases`;
const settings = `${bases}/${baseId}/einstellungen`;
const importPath = `${settings}/import`;
const source = `Quelle ${run}`;
let jobPath = "";

const get = (who: Name, path: string) =>
  fetch(new URL(path, baseUrl), {
    headers: { Cookie: cookies[who], Connection: "close" },
    redirect: "manual",
  });
async function open(who: Name, path: string): Promise<string> {
  const response = await get(who, path);
  expect(response.status, `${who} ${path}`).toBe(200);
  return response.text();
}
/** A page that does not exist for the account: nothing of its content comes. */
async function refused(who: Name, path: string, ...content: string[]) {
  const text = await (await get(who, path)).text();
  for (const part of content) expect(text).not.toContain(part);
}

beforeAll(async () => {
  const secret = compose([
    "exec",
    "-T",
    "app",
    "printenv",
    "BETTER_AUTH_SECRET",
  ]).trim();
  const sessions = names.map((n) => {
    const value = randomBytes(24).toString("hex");
    const signature = createHmac("sha256", secret)
      .update(value)
      .digest("base64");
    cookies[n] =
      `qatlas-one.session_token=${encodeURIComponent(`${value}.${signature}`)}`;
    return `('${randomUUID()}', now() + interval '1 hour', '${value}', now(), '${ids[n]}')`;
  });
  const role = (key: string) =>
    `(SELECT id FROM app.role WHERE workspace_id IS NULL AND key = '${key}')`;
  const out = psqlSession(
    "postgres",
    `INSERT INTO app.auth_user (id, name, email, email_verified) VALUES
  ${names.map((n) => `('${ids[n]}', 'Konto ${n}', '${n}-basesimport-${run}@example.test', true)`).join(",")};
INSERT INTO app.auth_session (id, expires_at, token, updated_at, user_id) VALUES ${sessions.join(",")};
INSERT INTO app.workspace (id, name) VALUES ('${ws}', 'ImportUi ${run}'), ('${otherWs}', 'ImportUi other ${run}');
INSERT INTO app.workspace_member (workspace_id, user_id, role_id) VALUES
  ('${ws}', '${ids.manager}', ${role("member")}),
  ('${ws}', '${ids.editor}', ${role("member")}),
  ('${ws}', '${ids.reader}', ${role("member")}),
  ('${ws}', '${ids.guest}', ${role("guest")}),
  ('${otherWs}', '${ids.outsider}', ${role("admin")});
INSERT INTO app.base (id, workspace_id, name) VALUES ('${baseId}', '${ws}', 'Lager ${run}');
INSERT INTO app.place_member (place_id, workspace_id, kind, user_id, role_id) VALUES
  ('${baseId}', '${ws}', 'base', '${ids.manager}', ${role("project_manager")}),
  ('${baseId}', '${ws}', 'base', '${ids.editor}', ${role("project_editor")}),
  ('${baseId}', '${ws}', 'base', '${ids.reader}', ${role("project_viewer")});
INSERT INTO app.base_table (id, workspace_id, base_id, name, position) VALUES ('${table}', '${ws}', '${baseId}', 'Geräte ${run}', 1);
INSERT INTO app.base_field (workspace_id, base_id, table_id, name, type, position) VALUES ('${ws}', '${baseId}', '${table}', 'Name', 'text', 1);`,
  );
  expect(out).not.toContain("ERROR");
  const response = await fetch(
    new URL(`/api/v1/bases/${baseId}/imports`, baseUrl),
    {
      method: "POST",
      headers: {
        Cookie: cookies.editor,
        Origin: new URL(baseUrl).origin,
        "Content-Type": "application/json",
        "Idempotency-Key": randomUUID(),
        Connection: "close",
      },
      body: JSON.stringify({ format: "csv", source }),
    },
  );
  expect(response.status).toBe(201);
  const { id } = (await response.json()) as { id: string };
  jobPath = `${importPath}/${id}`;
});

afterAll(() => {
  psql(
    "postgres",
    `DELETE FROM app.workspace WHERE id IN ('${ws}', '${otherWs}')`,
  );
  psql(
    "postgres",
    `DELETE FROM app.auth_user WHERE id IN (${Object.values(ids)
      .map((id) => `'${id}'`)
      .join(",")})`,
  );
});

const others = ["reader", "guest", "outsider", "stranger"] as const;

describe("the pages of an import into a base", () => {
  it("are offered to who may edit the base only", async () => {
    for (const who of ["manager", "editor"] as const) {
      expect(await open(who, settings)).toContain(`href="${importPath}"`);
      expect(await open(who, importPath)).toContain('type="file"');
    }
    expect(await open("reader", settings)).not.toContain(importPath);
    for (const who of others) {
      await refused(who, importPath, 'type="file"');
    }
  });

  it("shows an import to nobody else, not even to a manager", async () => {
    expect(await open("editor", jobPath)).toContain(source);
    expect(await open("editor", importPath)).toContain(`href="${jobPath}"`);
    for (const who of ["manager", ...others] as const) {
      await refused(who, jobPath, source);
    }
  });

  it("does not show it under another base or workspace", async () => {
    const id = jobPath.split("/").at(-1)!;
    await refused(
      "editor",
      `/workspaces/${otherWs}/bases/${baseId}/einstellungen/import/${id}`,
      source,
    );
    await refused(
      "editor",
      `${bases}/${randomUUID()}/einstellungen/import/${id}`,
      source,
    );
  });

  it("offers a new base from a file to who may create one", async () => {
    const link = `${bases}/importieren`;
    expect(await open("reader", bases)).toContain(`href="${link}"`);
    expect(await open("reader", link)).toContain('type="file"');
    expect(await open("guest", bases)).not.toContain(link);
    for (const who of ["guest", "outsider", "stranger"] as const) {
      await refused(who, link, 'type="file"');
    }
  });
});
