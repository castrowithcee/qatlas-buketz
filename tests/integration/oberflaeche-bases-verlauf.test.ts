import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { callWithValues } from "./forms";
import { baseUrl, compose, psqlSession } from "./stack";

// The pages of the history of a base and of an entry, and the actions behind them: who gets them and who does not.
// Everything belongs to this run and is removed with SQL.
const run = randomBytes(4).toString("hex");
const names = [
  "editor", // member, editor of the base
  "commenter", // member, commenter of the base
  "reader", // member, viewer of the base
  "stranger", // account without any workspace
  "outsider", // admin of another workspace
] as const;
type Name = (typeof names)[number];
const WITHOUT: Name[] = ["commenter", "reader", "stranger", "outsider"];
const ids = Object.fromEntries(names.map((n) => [n, randomUUID()])) as Record<
  Name,
  string
>;
const cookies = {} as Record<Name, string>;
const ws = { own: randomUUID(), other: randomUUID() };
const [base, table, field, entry] = Array.from({ length: 4 }, () =>
  randomUUID(),
) as [string, string, string, string];
const value = `Geheim ${run}`;
let line = "";

const admin = (text: string) => {
  const out = psqlSession("postgres", text);
  expect(out, text).not.toContain("ERROR");
  return out;
};
const role = (key: string) =>
  `(SELECT id FROM app.role WHERE workspace_id IS NULL AND key = '${key}')`;
const path = `/workspaces/${ws.own}/bases/${base}/verlauf`;
const entryPath = `/workspaces/${ws.own}/bases/${base}/tabellen/${table}/eintraege/${entry}/verlauf`;
const get = (at: string, who: Name) =>
  fetch(new URL(at, baseUrl), {
    headers: { Cookie: cookies[who] },
    redirect: "manual",
  });
const call = (action: string, who: Name, values: unknown[]) =>
  callWithValues(`[baseId]/verlauf:${action}`, path, cookies[who], values);

beforeAll(() => {
  const key = compose([
    "exec",
    "-T",
    "app",
    "printenv",
    "BETTER_AUTH_SECRET",
  ]).trim();
  const sessions = names.map((n) => {
    const token = randomBytes(24).toString("hex");
    const signature = createHmac("sha256", key).update(token).digest("base64");
    cookies[n] =
      `qatlas-one.session_token=${encodeURIComponent(`${token}.${signature}`)}`;
    return `('${randomUUID()}', now() + interval '1 hour', '${token}', now(), '${ids[n]}')`;
  });
  const placed = (n: Name, key: string) =>
    `('${base}', '${ws.own}', 'base', '${ids[n]}', ${role(key)})`;
  const at = `'${ws.own}', '${base}', '${table}'`;
  admin(`INSERT INTO app.auth_user (id, name, email, email_verified) VALUES
  ${names.map((n) => `('${ids[n]}', '${n} ${run}', '${n}-base-history-${run}@qatlas-one.test', true)`).join(",")};
INSERT INTO app.auth_session (id, expires_at, token, updated_at, user_id) VALUES ${sessions.join(",")};
INSERT INTO app.workspace (id, name) VALUES ('${ws.own}', 'Verlauf 1 ${run}'), ('${ws.other}', 'Verlauf 2 ${run}');
INSERT INTO app.workspace_member (workspace_id, user_id, role_id) VALUES
  ('${ws.own}', '${ids.editor}', ${role("member")}), ('${ws.own}', '${ids.commenter}', ${role("member")}),
  ('${ws.own}', '${ids.reader}', ${role("member")}), ('${ws.other}', '${ids.outsider}', ${role("admin")});
INSERT INTO app.base (id, workspace_id, name) VALUES ('${base}', '${ws.own}', 'Lager');
INSERT INTO app.place_member (place_id, workspace_id, kind, user_id, role_id) VALUES
  ${[placed("editor", "project_editor"), placed("commenter", "project_commenter"), placed("reader", "project_viewer")].join(",")};
INSERT INTO app.base_table (id, workspace_id, base_id, name, position) VALUES ('${table}', '${ws.own}', '${base}', 'Waren', 1);
INSERT INTO app.base_field (id, workspace_id, base_id, table_id, name, type, position) VALUES ('${field}', ${at}, 'Name', 'text', 1);`);
  admin(`BEGIN;
SELECT set_config('buketz.acting_account', '${ids.editor}', true);
INSERT INTO app.base_entry (id, workspace_id, base_id, table_id, doc, position)
  VALUES ('${entry}', ${at}, '${JSON.stringify({ [field]: value })}', 1);
COMMIT;`);
  line = /[0-9a-f-]{36}/.exec(
    admin(`SELECT id FROM app.base_history_line WHERE base_id = '${base}'`),
  )![0];
});

afterAll(() => {
  admin(`DELETE FROM app.workspace WHERE id IN ('${ws.own}', '${ws.other}');
DELETE FROM app.auth_user WHERE id IN (${names.map((n) => `'${ids[n]}'`).join(",")});`);
});

describe("the history pages of a base", () => {
  it("shows them and the way there to who may see the history", async () => {
    const page = await get(path, "editor");
    expect(page.status).toBe(200);
    expect(await page.text()).toContain("1 Eintrag angelegt");
    expect((await get(entryPath, "editor")).status).toBe(200);
  });

  it("is not there for anybody else", async () => {
    for (const who of WITHOUT) {
      expect((await get(path, who)).status, who).toBe(404);
      expect((await get(entryPath, who)).status, who).toBe(404);
    }
    const reader = await get(
      `/workspaces/${ws.own}/bases/${base}/tabellen/${table}?eintrag=${entry}`,
      "reader",
    );
    expect(reader.status).toBe(200);
    expect(await reader.text()).not.toContain(`${entry}/verlauf`);
  });

  it("gives the actions nothing to anybody else, and takes nothing back", async () => {
    expect(
      await call("lineChangesAction", "editor", [base, line, null]),
    ).toContain(value);
    for (const who of WITHOUT) {
      for (const [action, values] of [
        ["olderLinesAction", [base, {}, "1"]],
        ["lineChangesAction", [base, line, null]],
        [
          "olderEntryHistoryAction",
          [{ baseId: base, tableId: table, entryId: entry }, "999999999"],
        ],
      ] as const) {
        const answer = await call(action, who, [...values]);
        expect(answer, `${who} ${action}`).not.toContain(value);
        expect(answer, `${who} ${action}`).not.toContain('"items"');
      }
      expect(
        await call("previewUndoAction", who, [base, { lineId: line }]),
        who,
      ).toContain('"error"');
      expect(
        await call("undoAction", who, [base, { lineId: line }, ""]),
        who,
      ).toContain('"error"');
    }
    expect(
      admin(`SELECT count(*) FROM app.base_undo WHERE base_id = '${base}'`),
    ).toMatch(/\b0\b/);
  });
});
