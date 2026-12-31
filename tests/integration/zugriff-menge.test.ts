import { randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PROJECT_PERMISSIONS } from "@/lib/permissions/catalog";
import { psql, psqlSession } from "./stack";

// The visible places as a set and the question about a single place are the same rule: for every
// permission, account and token both give the same, and so does what the policies show. Everything
// is created and removed with SQL.
const run = randomBytes(4).toString("hex");
const uuids = <N extends string>(...names: N[]) =>
  Object.fromEntries(names.map((n) => [n, randomUUID()])) as Record<N, string>;
const list = (values: string[]) => values.map((v) => `'${v}'`).join(",");

const ws = uuids("w1", "w2", "w3");
const places = uuids("p1", "p2", "p3", "p4");
const workspaceOf = { p1: "w1", p2: "w1", p3: "w2", p4: "w3" } as const;
const accounts = uuids(
  "manager",
  "editor",
  "commenter",
  "viewer",
  "member", // of a workspace, but of no place
  "owner", // of a workspace, and a member of one of its places
  "foreign",
  "nobody", // without any membership
  "grouped", // in places only through groups
  "both", // viewer of its own, editor through a group
  "lead", // leads both groups, one of them is responsible for a place
);
type Account = keyof typeof accounts;
type Place = keyof typeof places;

const workspaceMembers: [keyof typeof ws, Account, "owner"?][] = [
  ["w1", "manager"],
  ["w1", "editor"],
  ["w1", "commenter"],
  ["w1", "viewer"],
  ["w1", "member"],
  ["w1", "owner", "owner"],
  ["w1", "grouped"],
  ["w1", "both"],
  ["w1", "lead"],
  ["w2", "manager"],
  ["w3", "foreign"],
];
const groups = uuids("g1", "g2");
type Group = keyof typeof groups;
const groupMembers: [Group, Account, "lead"?][] = [
  ["g1", "grouped"],
  ["g2", "grouped"],
  ["g1", "both"],
  ["g1", "lead", "lead"],
  ["g2", "lead", "lead"],
];
// Both in w1.
const groupRoles: [Place, Group, string, "responsible"?][] = [
  ["p1", "g1", "editor"],
  ["p2", "g1", "viewer"],
  ["p2", "g2", "commenter", "responsible"],
];
const placeMembers: [Place, Account, string][] = [
  ["p1", "manager", "manager"],
  ["p2", "manager", "viewer"],
  ["p3", "manager", "editor"],
  ["p1", "editor", "editor"],
  ["p1", "commenter", "commenter"],
  ["p2", "commenter", "manager"],
  ["p1", "viewer", "viewer"],
  ["p1", "owner", "viewer"],
  ["p1", "both", "viewer"],
  ["p4", "foreign", "manager"],
];

type Token = {
  owner: Account;
  ws?: string[];
  places?: string[];
  revoked?: true;
};
const tokens: Record<string, Token> = {
  unrestricted: { owner: "manager" },
  "one workspace": { owner: "manager", ws: [ws.w1] },
  "one place": { owner: "manager", places: [places.p1] },
  "a workspace and a place": {
    owner: "manager",
    ws: [ws.w2],
    places: [places.p2],
  },
  revoked: { owner: "manager", revoked: true },
  "revoked, restricted": {
    owner: "manager",
    places: [places.p1],
    revoked: true,
  },
  "restricted to places of others": {
    owner: "editor",
    ws: [ws.w3],
    places: [places.p2],
  },
  "of an account without places": { owner: "nobody" },
  "of the owner": { owner: "owner" },
  "of the owner, one place": { owner: "owner", places: [places.p2] },
  "of the owner, another workspace": { owner: "owner", ws: [ws.w2] },
  "through groups": { owner: "grouped" },
  "through groups, one place": { owner: "grouped", places: [places.p2] },
  "through groups, another workspace": { owner: "grouped", ws: [ws.w2] },
  "of a lead": { owner: "lead" },
  "of a lead, another place": { owner: "lead", places: [places.p1] },
};
const tokenIds = uuids(...Object.keys(tokens));

type Actor = [name: string, account: string, token: string];
const acting: Actor[] = [
  ...Object.entries(accounts).map(([n, id]): Actor => [n, id, ""]),
  ...Object.entries(tokens).map(([n, { owner }]): Actor => [
    `token ${n}`,
    accounts[owner],
    tokenIds[n]!,
  ]),
  ["account with a foreign token", accounts.editor, tokenIds.unrestricted!],
  ["account with an unknown token", accounts.manager, randomUUID()],
  ["unknown account", randomUUID(), ""],
];
const withoutAccount: Actor[] = [
  ["no account", "", ""],
  ["token without its account", "", tokenIds.unrestricted!],
];

// t1 in p1, t2 in p1 and p2 and blocked by t1, t3 in p3, t4 in p4. In the trash: t5 in p1, t6 in p1
// and past its time.
const tasks = uuids("t1", "t2", "t3", "t4", "t5", "t6");
const assignments: [keyof typeof tasks, Place][] = [
  ["t1", "p1"],
  ["t2", "p1"],
  ["t2", "p2"],
  ["t3", "p3"],
  ["t4", "p4"],
  ["t5", "p1"],
  ["t6", "p1"],
];
const taskWorkspace = { t1: "w1", t2: "w1", t3: "w2", t4: "w3" } as const;
const workspaceOfTask = (t: string) =>
  ws[taskWorkspace[t as keyof typeof taskWorkspace] ?? "w1"];

const role = (level: string, key: string) =>
  `(SELECT id FROM app.role WHERE workspace_id IS NULL AND level = '${level}' AND key = '${key}')`;

/** One transaction of the runtime role per actor. Returns the lines each of them printed. */
function perActor(actors: Actor[], sql: string): Map<string, string[]> {
  const out = psqlSession(
    "buketz_app",
    actors
      .map(
        ([, account, token]) => `\\echo ==
BEGIN;
SELECT set_config('buketz.acting_account', '${account}', true), set_config('buketz.acting_token', '${token}', true) \\g /dev/null
${sql}
ROLLBACK;`,
      )
      .join("\n"),
  );
  expect(out).not.toContain("ERROR");
  const parts = out.split(/^==$/m).slice(1);
  expect(parts).toHaveLength(actors.length);
  return new Map(
    actors.map(([name], i) => [name, parts[i]!.trim().split("\n")]),
  );
}

beforeAll(() => {
  const array = (values: string[]) => `ARRAY[${list(values)}]::uuid[]`;
  const out = psqlSession(
    "postgres",
    `INSERT INTO app.auth_user (id, name, email, email_verified) VALUES
  ${Object.entries(accounts)
    .map(
      ([n, id]) =>
        `('${id}', '${n}', '${n}-menge-${run}@qatlas-one.test', true)`,
    )
    .join(",")};
INSERT INTO app.workspace (id, name) VALUES
  ${Object.entries(ws)
    .map(([n, id]) => `('${id}', 'Menge ${n} ${run}')`)
    .join(",")};
INSERT INTO app.workspace_member (workspace_id, user_id, role_id) VALUES
  ${workspaceMembers.map(([w, n, key]) => `('${ws[w]}', '${accounts[n]}', ${role("workspace", key ?? "member")})`).join(",")};
INSERT INTO app.project (id, workspace_id, name) VALUES
  ${Object.entries(places)
    .map(
      ([n, id]) => `('${id}', '${ws[workspaceOf[n as Place]]}', '${n} ${run}')`,
    )
    .join(",")};
INSERT INTO app.place_member (place_id, workspace_id, user_id, role_id) VALUES
  ${placeMembers.map(([p, n, key]) => `('${places[p]}', '${ws[workspaceOf[p]]}', '${accounts[n]}', ${role("project", `project_${key}`)})`).join(",")};
INSERT INTO app.account_group (id, workspace_id, name) VALUES
  ${Object.entries(groups)
    .map(([n, id]) => `('${id}', '${ws.w1}', '${n} ${run}')`)
    .join(",")};
INSERT INTO app.account_group_member (group_id, workspace_id, user_id, lead) VALUES
  ${groupMembers.map(([g, n, lead]) => `('${groups[g]}', '${ws.w1}', '${accounts[n]}', ${lead === "lead"})`).join(",")};
INSERT INTO app.place_group (place_id, workspace_id, kind, group_id, role_id, responsible) VALUES
  ${groupRoles.map(([p, g, key, mark]) => `('${places[p]}', '${ws.w1}', 'project', '${groups[g]}', ${role("project", `project_${key}`)}, ${mark === "responsible"})`).join(",")};
INSERT INTO app.api_token (id, user_id, name, token_hash, prefix, workspace_ids, project_ids, revoked_at) VALUES
  ${Object.entries(tokens)
    .map(([n, t]) => {
      const scoped = t.ws !== undefined || t.places !== undefined;
      const scope = (ids?: string[]) => (scoped ? array(ids ?? []) : "NULL");
      return `('${tokenIds[n]}', '${accounts[t.owner]}', '${n}', 'menge-${n}-${run}', 'x', ${scope(t.ws)}, ${scope(t.places)}, ${t.revoked ? "now()" : "NULL"})`;
    })
    .join(",")};
INSERT INTO app.task_status (workspace_id, name, position, category)
  SELECT id, 'Menge ${run}', 1000, 'open' FROM app.workspace WHERE id IN (${list(Object.values(ws))});
INSERT INTO app.label (workspace_id, name, position, color)
  SELECT id, 'Menge ${run}', 1000, 'blue' FROM app.workspace WHERE id IN (${list(Object.values(ws))});
INSERT INTO app.field_definition (workspace_id, name, type)
  SELECT id, 'Menge ${run}', 'number' FROM app.workspace WHERE id IN (${list(Object.values(ws))});
INSERT INTO app.task (id, workspace_id, title, status_id, deleted_at)
  SELECT v.id, v.ws, 'x', s.id, v.deleted
    FROM (VALUES ${Object.entries(tasks)
      .map(
        ([n, id]) =>
          `('${id}'::uuid, '${workspaceOfTask(n)}'::uuid, ${n === "t5" ? "now()" : n === "t6" ? "now() - interval '31 days'" : "NULL::timestamptz"})`,
      )
      .join(",")}) v (id, ws, deleted)
    JOIN app.task_status s ON s.workspace_id = v.ws AND s.name = 'Menge ${run}';
INSERT INTO app.task_project (task_id, project_id, workspace_id) VALUES
  ${assignments.map(([t, p]) => `('${tasks[t]}', '${places[p]}', '${ws[workspaceOf[p]]}')`).join(",")};
INSERT INTO app.task_label (task_id, workspace_id, label_id)
  SELECT t.id, t.workspace_id, l.id FROM app.task t
    JOIN app.label l ON l.workspace_id = t.workspace_id AND l.name = 'Menge ${run}'
   WHERE t.id IN (${list(Object.values(tasks))});
INSERT INTO app.field_value (workspace_id, definition_id, type, task_id, number_value)
  SELECT t.workspace_id, d.id, 'number', t.id, 1 FROM app.task t
    JOIN app.field_definition d ON d.workspace_id = t.workspace_id AND d.name = 'Menge ${run}'
   WHERE t.id IN (${list(Object.values(tasks))});
INSERT INTO app.field_value (workspace_id, definition_id, type, project_id, number_value)
  SELECT p.workspace_id, d.id, 'number', p.id, 1 FROM app.project p
    JOIN app.field_definition d ON d.workspace_id = p.workspace_id AND d.name = 'Menge ${run}'
   WHERE p.id IN (${list(Object.values(places))});
INSERT INTO app.task_dependency (task_id, blocker_id, workspace_id)
  VALUES ('${tasks.t2}', '${tasks.t1}', '${ws.w1}');
-- The parent of t1 is in the trash.
INSERT INTO app.task_parent (task_id, parent_id, workspace_id) VALUES
  ('${tasks.t2}', '${tasks.t1}', '${ws.w1}'), ('${tasks.t1}', '${tasks.t5}', '${ws.w1}');
-- A trigger names the acting account as the one who claims. The worker ends claims of accounts that
-- may not edit the task, so everyone claims only in their own places.
SELECT set_config('buketz.acting_account', '${accounts.foreign}', false);
INSERT INTO app.task_claim (task_id, workspace_id, expires_at)
  VALUES ('${tasks.t4}', '${ws.w3}', now() + interval '1 hour');
SELECT set_config('buketz.acting_account', '${accounts.manager}', false);
INSERT INTO app.task_claim (task_id, workspace_id, expires_at)
  SELECT id, workspace_id, now() + interval '1 hour' FROM app.task
   WHERE id IN (${list([tasks.t1, tasks.t2, tasks.t3, tasks.t5, tasks.t6])});
INSERT INTO app.task_comment (task_id, workspace_id, body)
  SELECT id, workspace_id, 'x' FROM app.task WHERE id IN (${list(Object.values(tasks))});
INSERT INTO app.task_history (task_id, workspace_id, field)
  SELECT id, workspace_id, 'title' FROM app.task WHERE id IN (${list(Object.values(tasks))});
SELECT app.append_change(tp.workspace_id, tp.project_id, 'task', tp.task_id, 'upsert', 1, NULL)
  FROM app.task_project tp WHERE tp.task_id IN (${list(Object.values(tasks))});
BEGIN;
INSERT INTO app.page (id, workspace_id, place_id, position, title, version)
  SELECT p.id, p.workspace_id, p.id, 1, 'x', 2 FROM app.project p
   WHERE p.id IN (${list(Object.values(places))});
INSERT INTO app.page_version (page_id, workspace_id, number, title, content)
  SELECT id, workspace_id, n, title, '' FROM app.page, generate_series(1, 2) n
   WHERE id IN (${list(Object.values(places))});
INSERT INTO app.page_state (page_id, workspace_id, revision, format, state)
  SELECT page_id, workspace_id, n, 1, '\\x0000'::bytea FROM app.page_head, generate_series(0, 1) n
   WHERE page_id IN (${list(Object.values(places))});
INSERT INTO app.page_change (page_id, workspace_id, revision, yjs_update, blocks)
  SELECT page_id, workspace_id, n, '\\x0000'::bytea, '{}'::text[] FROM app.page_head, generate_series(1, 2) n
   WHERE page_id IN (${list(Object.values(places))});
INSERT INTO app.page_content (page_id, workspace_id, revision, content)
  SELECT page_id, workspace_id, 2, '{}'::jsonb FROM app.page_head WHERE page_id IN (${list(Object.values(places))});
UPDATE app.page_head SET revision = 2, state_revision = 1 WHERE page_id IN (${list(Object.values(places))});
INSERT INTO app.file (id, workspace_id, project_id, name)
  SELECT id, workspace_id, id, 'x' FROM app.project WHERE id IN (${list(Object.values(places))});
INSERT INTO app.file_version (file_id, workspace_id, number, name, content_type, size, sha256, storage_key)
  SELECT id, workspace_id, 1, name, 'x', 0, repeat('0', 64), concat_ws('/', substr(id::text, 1, 2), substr(id::text, 3, 2), replace(id::text, '-', '')) FROM app.file
   WHERE id IN (${list(Object.values(places))});
COMMIT;
INSERT INTO app.instructions (workspace_id, project_id)
  SELECT workspace_id, id FROM app.project WHERE id IN (${list(Object.values(places))});
UPDATE app.instructions SET text = 'x' WHERE project_id IN (${list(Object.values(places))});
INSERT INTO app.task_attachment (task_id, workspace_id, project_id, file_id)
  SELECT task_id, workspace_id, project_id, project_id FROM app.task_project
   WHERE task_id IN (${list(Object.values(tasks))});
BEGIN;
INSERT INTO app.task_description_head (task_id, workspace_id, revision, text, state_revision)
  SELECT id, workspace_id, 1, 'x', 0 FROM app.task WHERE id IN (${list(Object.values(tasks))});
INSERT INTO app.task_description_state (task_id, workspace_id, revision, format, state)
  SELECT id, workspace_id, 0, 1, '\\x0000'::bytea FROM app.task WHERE id IN (${list(Object.values(tasks))});
INSERT INTO app.task_description_change (task_id, workspace_id, revision, yjs_update, blocks)
  SELECT id, workspace_id, 1, '\\x0000'::bytea, '{}'::text[] FROM app.task WHERE id IN (${list(Object.values(tasks))});
COMMIT;
INSERT INTO app.task_version_actor (task_id, workspace_id, number, position, account_id)
  SELECT task_id, workspace_id, number, 1, '${accounts.manager}' FROM app.task_version
   WHERE task_id IN (${list(Object.values(tasks))});`,
  );
  expect(out).not.toContain("ERROR");
});

afterAll(() => {
  const out = psqlSession(
    "postgres",
    `DELETE FROM app.workspace WHERE id IN (${list(Object.values(ws))});
DELETE FROM app.auth_user WHERE id IN (${list(Object.values(accounts))});`,
  );
  expect(out).not.toContain("ERROR");
});

const nameOf = new Map(Object.entries(places).map(([n, id]) => [id, n]));

describe("the places in which an actor has a permission", () => {
  // Line per permission: the set, the answers for the single places, and in which of them the actor
  // is one of the accounts with the permission.
  const question = `SELECT x.perm,
       ARRAY(SELECT app.places_with_permission(x.perm) ORDER BY 1),
       ARRAY(SELECT p FROM unnest(ARRAY[${list(Object.values(places))}]::uuid[]) p
              WHERE app.has_place_permission(p, x.perm) ORDER BY 1),
       ARRAY(SELECT p FROM unnest(ARRAY[${list(Object.values(places))}]::uuid[]) p
              WHERE app.acting_account() IN (SELECT app.accounts_with_permission(p, x.perm)) ORDER BY 1)
  FROM unnest(ARRAY[${list([...PROJECT_PERMISSIONS, "projects.create", "nope"])}]) WITH ORDINALITY x (perm, n)
 ORDER BY x.n;`;

  it("are the same as a set, asked one by one and by account", () => {
    const answers = perActor([...acting, ...withoutAccount], question);
    for (const [name, lines] of answers) {
      expect(lines, name).toHaveLength(PROJECT_PERMISSIONS.length + 2);
      for (const line of lines) {
        const [permission, set, single, listed] = line.split("|");
        expect(set, `${name} ${permission}`).toBe(single);
        expect(listed, `${name} ${permission}`).toBe(single);
      }
    }
    // Both could be wrong in the same way.
    const allowed = (name: string, permission: string) =>
      answers
        .get(name)!
        .find((line) => line.startsWith(`${permission}|`))!
        .split("|")[1]!
        .replace(/[{}]/g, "")
        .split(",")
        .filter(Boolean)
        .map((id) => nameOf.get(id))
        .sort();
    const view = (name: string) => allowed(name, "project.view");
    expect(view("manager")).toEqual(["p1", "p2", "p3"]);
    // Every group counts, and of several roles the strongest.
    expect(view("grouped")).toEqual(["p1", "p2"]);
    expect(allowed("grouped", "project.comment")).toEqual(["p1", "p2"]);
    expect(allowed("grouped", "project.edit")).toEqual(["p1"]);
    expect(allowed("grouped", "project.manage")).toEqual([]);
    expect(allowed("both", "project.edit")).toEqual(["p1"]);
    // A lead manages where the group is responsible, and nowhere else.
    expect(view("lead")).toEqual(["p1", "p2"]);
    expect(allowed("lead", "project.edit")).toEqual(["p1", "p2"]);
    expect(allowed("lead", "project.manage")).toEqual(["p2"]);
    expect(allowed("token of a lead", "project.manage")).toEqual(["p2"]);
    expect(view("token of a lead, another place")).toEqual(["p1"]);
    expect(allowed("token of a lead, another place", "project.manage")).toEqual(
      [],
    );
    expect(allowed("viewer", "project.edit")).toEqual([]);
    expect(view("token through groups")).toEqual(["p1", "p2"]);
    expect(view("token through groups, one place")).toEqual(["p2"]);
    expect(view("viewer")).toEqual(["p1"]);
    expect(view("foreign")).toEqual(["p4"]);
    expect(view("owner")).toEqual(["p1", "p2"]);
    expect(view("token of the owner")).toEqual(["p1", "p2"]);
    expect(view("token of the owner, one place")).toEqual(["p2"]);
    expect(view("token unrestricted")).toEqual(["p1", "p2", "p3"]);
    expect(view("token one workspace")).toEqual(["p1", "p2"]);
    expect(view("token one place")).toEqual(["p1"]);
    expect(view("token a workspace and a place")).toEqual(["p2", "p3"]);
    for (const name of [
      "member",
      "nobody",
      "token revoked",
      "token revoked, restricted",
      "token restricted to places of others",
      "token of an account without places",
      "token of the owner, another workspace",
      "token through groups, another workspace",
      "account with a foreign token",
      "account with an unknown token",
      "unknown account",
      "no account",
      "token without its account",
    ]) {
      expect(view(name), name).toEqual([]);
    }
  });

  it("cannot be asked for another account", () => {
    const out = psqlSession(
      "buketz_app",
      `SELECT * FROM app.account_places('${accounts.manager}', 'project.view');
SELECT * FROM app.place_roles('${accounts.manager}');
SELECT * FROM app.place_people('${places.p1}');
SELECT * FROM app.acting_token_covers('${places.p1}', '${ws.w1}', 'project.view');`,
    );
    expect(out.match(/permission denied for function/g)).toHaveLength(4);
  });
});

describe("what the policies show", () => {
  const ownTasks = `IN (${list(Object.values(tasks))})`;
  const ownPlaces = `IN (${list(Object.values(places))})`;
  // What has to be visible, asked for every row with the question about a single task or place.
  const expected = [
    ...Object.values(tasks).flatMap((t) => [
      ...[
        "task",
        "task_label",
        "task_claim",
        "task_comment",
        "field_value",
      ].map((table) => [table, t, "task", t, "project.view"]),
      ["task_history", t, "task", t, "project.history"],
      ["task_version", t, "task", t, "project.history"],
      ["task_version_actor", t, "task", t, "project.history"],
      ["task_description_head", t, "task", t, "project.view"],
      ["task_description_state", t, "task", t, "project.edit"],
      ["task_description_change", t, "task", t, "project.edit"],
    ]),
    ...assignments.flatMap(([t, p]) =>
      ["task_project", "change"].map((table) => [
        table,
        `${tasks[t]} ${places[p]}`,
        "place",
        places[p],
        "project.view",
      ]),
    ),
    ...assignments.flatMap(([t, p]) =>
      [
        ["task", tasks[t]],
        ["place", places[p]],
      ].map((asked) => [
        "task_attachment",
        `${tasks[t]} ${places[p]}`,
        ...asked,
        "project.view",
      ]),
    ),
    ["task_dependency", tasks.t2, "task", tasks.t2, "project.view"],
    ["task_dependency", tasks.t2, "task", tasks.t1, "project.view"],
    ["task_parent", tasks.t2, "task", tasks.t2, "project.view"],
    ["task_parent", tasks.t2, "task", tasks.t1, "project.view"],
    ["task_parent", tasks.t1, "task", tasks.t1, "project.view"],
    ["task_parent", tasks.t1, "task", tasks.t5, "project.view"],
    ...Object.values(places).flatMap((p) => [
      ...[
        "place",
        "project",
        "page",
        "page_head",
        "page_content",
        "project_value",
        "instructions",
      ].map((table) => [table, p, "place", p, "project.view"]),
      // The last checkpoint and what follows it, the rest is for those who edit.
      ["page_state", `${p} 1`, "place", p, "project.view"],
      ["page_state", `${p} 0`, "place", p, "project.edit"],
      ["page_change", `${p} 2`, "place", p, "project.view"],
      ["page_change", `${p} 1`, "place", p, "project.edit"],
      ["instructions_version", p, "place", p, "project.history"],
      ["page_version", `${p} 2`, "place", p, "project.history"],
      ["page_version", `${p} 1`, "place", p, "project.history"],
    ]),
    ...groupRoles.map(([p, g]) => [
      "place_group",
      `${places[p]} ${groups[g]}`,
      "place",
      places[p],
      "project.view",
    ]),
  ];
  const question = `WITH single AS (
  SELECT e.tab, e.key FROM (VALUES ${expected.map((row) => `(${list(row)})`).join(",")}) e (tab, key, kind, ref, perm)
   GROUP BY e.tab, e.key
  HAVING bool_and(CASE e.kind WHEN 'task' THEN app.has_task_permission(e.ref::uuid, e.perm)
                              ELSE app.has_place_permission(e.ref::uuid, e.perm) END)
), shown AS (
  SELECT 'task' AS tab, id::text AS key FROM app.task WHERE id ${ownTasks}
  UNION ALL SELECT 'task_label', task_id::text FROM app.task_label WHERE task_id ${ownTasks}
  UNION ALL SELECT 'task_claim', task_id::text FROM app.task_claim WHERE task_id ${ownTasks}
  UNION ALL SELECT 'task_comment', task_id::text FROM app.task_comment WHERE task_id ${ownTasks}
  UNION ALL SELECT 'field_value', task_id::text FROM app.field_value WHERE task_id ${ownTasks}
  UNION ALL SELECT 'task_history', task_id::text FROM app.task_history WHERE task_id ${ownTasks}
  UNION ALL SELECT 'task_version', task_id::text FROM app.task_version WHERE task_id ${ownTasks}
  UNION ALL SELECT 'task_version_actor', task_id::text FROM app.task_version_actor WHERE task_id ${ownTasks}
  UNION ALL SELECT 'task_description_head', task_id::text FROM app.task_description_head WHERE task_id ${ownTasks}
  UNION ALL SELECT 'task_description_state', task_id::text FROM app.task_description_state WHERE task_id ${ownTasks}
  UNION ALL SELECT 'task_description_change', task_id::text FROM app.task_description_change WHERE task_id ${ownTasks}
  UNION ALL SELECT 'task_dependency', task_id::text FROM app.task_dependency WHERE task_id ${ownTasks}
  UNION ALL SELECT 'task_parent', task_id::text FROM app.task_parent WHERE task_id ${ownTasks}
  UNION ALL SELECT 'task_project', concat_ws(' ', task_id, project_id) FROM app.task_project WHERE task_id ${ownTasks}
  UNION ALL SELECT 'task_attachment', concat_ws(' ', task_id, project_id) FROM app.task_attachment WHERE task_id ${ownTasks}
  UNION ALL SELECT 'change', concat_ws(' ', object_id, project_id) FROM app.change WHERE object_id ${ownTasks}
  UNION ALL SELECT 'place', id::text FROM app.place WHERE id ${ownPlaces}
  UNION ALL SELECT 'place_group', concat_ws(' ', place_id, group_id) FROM app.place_group WHERE place_id ${ownPlaces}
  UNION ALL SELECT 'project', id::text FROM app.project WHERE id ${ownPlaces}
  UNION ALL SELECT 'page', id::text FROM app.page WHERE id ${ownPlaces}
  UNION ALL SELECT 'page_head', page_id::text FROM app.page_head WHERE page_id ${ownPlaces}
  UNION ALL SELECT 'page_content', page_id::text FROM app.page_content WHERE page_id ${ownPlaces}
  UNION ALL SELECT 'page_state', concat_ws(' ', page_id, revision) FROM app.page_state WHERE page_id ${ownPlaces}
  UNION ALL SELECT 'page_change', concat_ws(' ', page_id, revision) FROM app.page_change WHERE page_id ${ownPlaces}
  UNION ALL SELECT 'project_value', project_id::text FROM app.field_value WHERE project_id ${ownPlaces}
  UNION ALL SELECT 'instructions', id::text FROM app.instructions WHERE id ${ownPlaces}
  UNION ALL SELECT 'instructions_version', instructions_id::text FROM app.instructions_version WHERE instructions_id ${ownPlaces}
  UNION ALL SELECT 'page_version', concat_ws(' ', page_id, number) FROM app.page_version WHERE page_id ${ownPlaces}
)
SELECT count(*), count(*) FILTER (WHERE single.key IS NULL), count(*) FILTER (WHERE shown.key IS NULL),
       string_agg(tab, ',' ORDER BY tab) FILTER (WHERE single.key IS NULL OR shown.key IS NULL)
  FROM shown FULL JOIN single USING (tab, key);`;

  it("is what the actor has the permission for, row by row", () => {
    const answers = perActor(acting, question);
    for (const [name, [line]] of answers) {
      expect(line, name).toMatch(/^\d+\|0\|0\|$/);
    }
    const count = (name: string) =>
      Number(answers.get(name)![0]!.split("|")[0]);
    expect(count("nobody")).toBe(0);
    expect(count("token revoked")).toBe(0);
    expect(count("viewer")).toBeGreaterThan(0);
    expect(count("manager")).toBeGreaterThan(count("viewer"));
    expect(count("owner")).toBeGreaterThan(count("viewer"));
    expect(count("token of the owner, one place")).toBeGreaterThan(0);
    expect(count("token of the owner, another workspace")).toBe(0);
    expect(count("grouped")).toBeGreaterThan(count("viewer"));
    expect(count("token through groups, another workspace")).toBe(0);
  });

  it("without an account are only the tasks whose time in the trash is over", () => {
    const answers = perActor(
      withoutAccount,
      `SELECT 'task', id FROM app.task WHERE id ${ownTasks}
UNION ALL SELECT 'task_project', task_id FROM app.task_project WHERE task_id ${ownTasks}
UNION ALL SELECT 'comment', task_id FROM app.task_comment WHERE task_id ${ownTasks}
UNION ALL SELECT 'attachment', task_id FROM app.task_attachment WHERE task_id ${ownTasks}
UNION ALL SELECT 'page', id FROM app.page WHERE id ${ownPlaces}
UNION ALL SELECT 'change', object_id FROM app.change WHERE object_id ${ownTasks};
DELETE FROM app.task WHERE id ${ownTasks} RETURNING 'deleted', id;`,
    );
    for (const [name, lines] of answers) {
      expect(lines, name).toEqual([
        `task|${tasks.t6}`,
        `task_project|${tasks.t6}`,
        `deleted|${tasks.t6}`,
      ]);
    }
  });

  it("stays the same within a transaction that writes", () => {
    const seen = `SELECT count(*) FROM app.task WHERE id = '${tasks.t1}';`;
    const created = randomUUID();
    const answers = perActor(
      acting.filter(
        ([name]) => name === "editor" || name === "token one place",
      ),
      `INSERT INTO app.task_project (task_id, project_id, workspace_id) VALUES ('${created}', '${places.p1}', '${ws.w1}');
INSERT INTO app.task (id, workspace_id, title, status_id, created_by, created_by_token)
  SELECT '${created}', '${ws.w1}', 'new', id, app.acting_account(), app.acting_token() FROM app.task_status WHERE name = 'Menge ${run}'
  RETURNING title;
UPDATE app.task SET deleted_at = now() WHERE id = '${tasks.t1}' RETURNING 'deleted';
${seen}
SELECT count(*) FROM app.task_comment WHERE task_id = '${tasks.t1}';
SELECT set_config('buketz.task_trash', 'on', true) \\g /dev/null
${seen}
SELECT count(*) FROM app.task_comment WHERE task_id = '${tasks.t1}';
UPDATE app.task SET deleted_at = NULL WHERE id = '${tasks.t1}' RETURNING 'restored';
SELECT set_config('buketz.task_trash', 'off', true) \\g /dev/null
${seen}`,
    );
    for (const [name, lines] of answers) {
      expect(lines, name).toEqual([
        "new",
        "deleted",
        "0",
        "0",
        "1",
        "0",
        "restored",
        "1",
      ]);
    }
  });
});

describe("the policies for reading", () => {
  it("ask for the set instead of a function per row", () => {
    // The rest judges a task that is or was in the trash, see the migration of app.task.
    expect(
      psql(
        "postgres",
        `SELECT string_agg(policyname, ',' ORDER BY policyname) FROM pg_policies
          WHERE schemaname = 'app' AND cmd = 'SELECT' AND qual ~ 'has_(place|project|task|task_project)_permission'`,
      ),
    ).toBe("task_select");
  });

  it("build the set once per query", () => {
    const plan = perActor(
      [acting[0]!],
      "EXPLAIN (ANALYZE, TIMING OFF, COSTS OFF) SELECT count(*) FROM app.page;",
    )
      .get("manager")!
      .join("\n");
    expect(plan).toContain("hashed SubPlan");
    expect(plan).toMatch(/ProjectSet \(actual rows=3\S* loops=1\)/);
  });

  it("keep the plans of what they ask", () => {
    // CREATE OR REPLACE drops the setting without a word, and planning takes longer than the call.
    const functions =
      "has_place_permission,places_with_permission,shared_pages,visible_groups";
    expect(
      psql(
        "postgres",
        `SELECT string_agg(proname, ',' ORDER BY proname) FROM pg_proc
          WHERE pronamespace = 'app'::regnamespace AND proname = ANY (string_to_array('${functions}', ','))
            AND 'plan_cache_mode=force_generic_plan' = ANY (proconfig)`,
      ),
    ).toBe(functions);
  });
});
