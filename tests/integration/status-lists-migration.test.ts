import { randomBytes, randomUUID } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, expect, it } from "vitest";
import { compose } from "./stack";

// The migrations that put the statuses and types of a workspace into its first lists, in a database of its own that
// has tasks already.
const database = `lists_${randomBytes(4).toString("hex")}`;
const directory = join(process.cwd(), "db/migrations");
const versionOf = (file: string) => Number(/^V(\d+)__/.exec(file)![1]);
const files = readdirSync(directory).sort(
  (a, b) => versionOf(a) - versionOf(b),
);
const named = (name: string) =>
  files.findIndex((file) => file.endsWith(`__${name}.sql`));

const inContainer = (command: string, input: string) =>
  compose(["exec", "-T", "db", "sh", "-c", command], { input });
const asSuperuser = (statements: string, name = database) =>
  inContainer(
    `psql -h 127.0.0.1 -U postgres -d ${name} -v ON_ERROR_STOP=1 -tAq -f -`,
    statements,
  ).trim();
/** Those from the first up to but without the second, each in its transaction. */
const migrate = (from: number, to: number) =>
  inContainer(
    `PGPASSWORD="$MIGRATOR_PASSWORD" psql -h 127.0.0.1 -U buketz_migrator -d ${database} -v ON_ERROR_STOP=1 -q -f - > /dev/null`,
    files
      .slice(from, to)
      .map(
        (file) =>
          `BEGIN;\n${readFileSync(join(directory, file), "utf8")}\nCOMMIT;`,
      )
      .join("\n"),
  );

afterAll(() => {
  asSuperuser(`DROP DATABASE IF EXISTS ${database};`, "postgres");
});

it("changes nothing of what is there, and the former version goes on between them", () => {
  asSuperuser(`CREATE DATABASE ${database} OWNER buketz_migrator;`, "postgres");
  asSuperuser("ALTER SCHEMA public OWNER TO buketz_migrator;");
  migrate(0, named("status_lists"));

  const [used, plain] = [randomUUID(), randomUUID()];
  const [first, second] = [randomUUID(), randomUUID()];
  const tasks = Array.from({ length: 4 }, () => randomUUID());
  const status = (name: string) =>
    `(SELECT id FROM app.task_status WHERE workspace_id = '${used}' AND name = '${name}')`;
  const type = (name: string) =>
    `(SELECT id FROM app.task_type WHERE workspace_id = '${used}' AND name = '${name}')`;
  const project = (id: string, name: string, workspace = used) =>
    `INSERT INTO app.project (id, workspace_id, name) VALUES ('${id}', '${workspace}', '${name}');`;
  const into = (task: string, where: string) =>
    `INSERT INTO app.task_project (task_id, project_id, workspace_id) VALUES ('${task}', '${where}', '${used}');`;
  const task = (id: string, its: string, kind: string) =>
    `INSERT INTO app.task (id, workspace_id, title, status_id, type_id) VALUES ('${id}', '${used}', 'T', ${its}, ${kind});`;
  asSuperuser(`INSERT INTO app.workspace (id, name) VALUES ('${used}', 'Used'), ('${plain}', 'Plain');
INSERT INTO app.task_status (workspace_id, name, position, category, active) VALUES
  ('${used}', 'Wartet', 2.5, 'open', true), ('${used}', 'Alt', 9, 'open', false);
INSERT INTO app.task_type (workspace_id, name, position, active) VALUES ('${used}', 'Idee', 3, false);
UPDATE app.task_status SET name = 'Fertig' WHERE workspace_id = '${used}' AND name = 'Erledigt';
${project(first, "First")}${project(second, "Second")}${project(randomUUID(), "Elsewhere", plain)}
BEGIN;
${into(tasks[0]!, first)}${task(tasks[0]!, status("Alt"), type("Idee"))}
${into(tasks[1]!, first)}${task(tasks[1]!, status("Fertig"), "NULL")}
${into(tasks[2]!, second)}${task(tasks[2]!, status("Wartet"), type("Fehler"))}
COMMIT;
${into(tasks[0]!, second)}
UPDATE app.task SET title = 'Changed' WHERE id = '${tasks[0]}';`);

  const all = (table: string, without = "") =>
    `SELECT '${table}', count(*), md5(string_agg(r.one, ',' ORDER BY r.one)) FROM (
       SELECT (to_jsonb(x.*) - '{${without}}'::text[])::text AS one FROM app.${table} x) r;`;
  const state = () =>
    asSuperuser(`${all("task")}
${all("task_status", "list_id")}
${all("task_type", "list_id")}
${all("project", "status_list_id,status_list_owner_id,type_list_id,type_list_owner_id")}
${["task_project", "task_number", "task_history", "task_version", "search_entry", "change", "audit_entry", "notification"].map((table) => all(table)).join("\n")}`);
  const before = state();
  expect(before).toMatch(/^task\|3\|/);

  migrate(named("status_lists"), named("project_lists"));
  expect(state()).toBe(before);
  asSuperuser(`BEGIN;
INSERT INTO app.task_status (workspace_id, name, position, category) VALUES ('${used}', 'Zwischendurch', 10, 'open');
INSERT INTO app.workspace (name) VALUES ('Zwischendurch');
${project(randomUUID(), "Zwischendurch")}
COMMIT;`);
  const meanwhile = state();
  migrate(named("project_lists"), named("task_lists") + 1);
  expect(state()).toBe(meanwhile);

  // One list of each for every workspace, and everything of the workspace in it.
  expect(
    asSuperuser(`SELECT count(*) FROM app.workspace w
 WHERE (SELECT count(*) FROM app.status_list l WHERE l.workspace_id = w.id AND l.project_id IS NULL) <> 1
    OR (SELECT count(*) FROM app.type_list l WHERE l.workspace_id = w.id AND l.project_id IS NULL) <> 1;
SELECT count(*) FROM app.task_status s WHERE s.list_id <> app.first_status_list(s.workspace_id);
SELECT count(*) FROM app.task_type y WHERE y.list_id <> app.first_type_list(y.workspace_id);
SELECT count(*) FROM app.project p
 WHERE (p.status_list_id, p.type_list_id) <> (app.first_status_list(p.workspace_id), app.first_type_list(p.workspace_id));`).split(
      "\n",
    ),
  ).toEqual(["0", "0", "0", "0"]);
  expect(
    asSuperuser(`SELECT count(*), count(DISTINCT h.task_id), bool_and(s.list_id = p.status_list_id)
  FROM app.task_homes(ARRAY(SELECT id FROM app.task)) h
  JOIN app.project p ON p.id = h.project_id
  JOIN app.task t ON t.id = h.task_id
  JOIN app.task_status s ON s.id = t.status_id;
SELECT project_id FROM app.task_homes('{${tasks[0]}}');`).split("\n"),
  ).toEqual(["3|3|t", first]);

  // The former version is still there.
  const late = randomUUID();
  asSuperuser(`${project(late, "Late")}
INSERT INTO app.task_type (workspace_id, name, position) VALUES ('${used}', 'Late', 11);
BEGIN;
${into(tasks[3]!, late)}${task(tasks[3]!, status("Zwischendurch"), type("Late"))}
COMMIT;`);
  expect(
    asSuperuser(`SELECT s.list_id = p.status_list_id AND y.list_id = p.type_list_id
  FROM app.task t JOIN app.project p ON p.id = '${late}'
  JOIN app.task_status s ON s.id = t.status_id JOIN app.task_type y ON y.id = t.type_id
 WHERE t.id = '${tasks[3]}';`),
  ).toBe("t");
}, 180_000);

it("marks the oldest list as the default one, and the former version goes on without a word on it", () => {
  migrate(named("task_lists") + 1, named("default_status_list"));
  const [workspace, younger] = [randomUUID(), randomUUID()];
  asSuperuser(`INSERT INTO app.workspace (id, name) VALUES ('${workspace}', 'Several');
INSERT INTO app.status_list (id, workspace_id, name, created_at) VALUES ('${younger}', '${workspace}', 'Younger', now() + interval '1 day');`);
  const before = asSuperuser(
    `SELECT app.first_status_list('${workspace}'), app.first_type_list('${workspace}')`,
  );
  const versions = () =>
    asSuperuser(`SELECT sum(version) FROM app.status_list;
SELECT sum(version) FROM app.type_list; SELECT sum(version) FROM app.project;`);
  const untouched = versions();

  const late = (name: string) =>
    `INSERT INTO app.workspace (name) VALUES ('${name}');
INSERT INTO app.project (workspace_id, name) VALUES ('${workspace}', '${name}');`;
  migrate(named("default_status_list"), named("default_status_list") + 1);
  expect(versions()).toBe(untouched);
  asSuperuser(late("Between"));
  migrate(named("default_type_list"), files.length);

  const withoutOne = () =>
    asSuperuser(`SELECT count(*) FROM app.workspace w
 WHERE (SELECT count(*) FROM app.status_list l WHERE l.workspace_id = w.id AND l.is_default) <> 1
    OR (SELECT count(*) FROM app.type_list l WHERE l.workspace_id = w.id AND l.is_default) <> 1;`);
  expect(withoutOne()).toBe("0");
  expect(
    asSuperuser(`SELECT (SELECT id FROM app.status_list WHERE workspace_id = '${workspace}' AND is_default),
                        (SELECT id FROM app.type_list WHERE workspace_id = '${workspace}' AND is_default)`),
  ).toBe(before);

  // What the former version writes names no default list, also where it deletes the one there is.
  asSuperuser(`${late("Afterwards")}
INSERT INTO app.status_list (workspace_id, name, created_at) VALUES ('${workspace}', 'Oldest', now() - interval '1 year');`);
  expect(withoutOne()).toBe("0");
  expect(
    asSuperuser(
      `SELECT app.first_status_list('${workspace}'), app.first_type_list('${workspace}')`,
    ),
  ).toBe(before);
  asSuperuser(`UPDATE app.project SET status_list_id = '${younger}' WHERE workspace_id = '${workspace}';
DELETE FROM app.status_list WHERE workspace_id = '${workspace}' AND is_default;`);
  expect(withoutOne()).toBe("0");
  expect(
    asSuperuser(
      `SELECT name FROM app.status_list WHERE workspace_id = '${workspace}' AND is_default`,
    ),
  ).toBe("Oldest");
}, 180_000);
