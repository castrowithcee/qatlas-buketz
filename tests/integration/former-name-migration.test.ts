import { randomBytes } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, expect, it } from "vitest";
import { compose } from "./stack";

// The migration that gives stored imports the name of today, in a database of its own that has some from before.
const database = `former_${randomBytes(4).toString("hex")}`;
const directory = join(process.cwd(), "db/migrations");
const versionOf = (file: string) => Number(/^V(\d+)__/.exec(file)![1]);
const files = readdirSync(directory).sort(
  (a, b) => versionOf(a) - versionOf(b),
);
const at = files.findIndex((file) => file.endsWith("__qatlas_one.sql"));
const sqlOf = (file: string) => readFileSync(join(directory, file), "utf8");

const inContainer = (command: string, input: string) =>
  compose(["exec", "-T", "db", "sh", "-c", command], { input });
const asSuperuser = (statements: string, name = database) =>
  inContainer(
    `psql -h 127.0.0.1 -U postgres -d ${name} -v ON_ERROR_STOP=1 -tAq -f -`,
    statements,
  ).trim();
const rows = (query: string) => asSuperuser(query).split("\n");

afterAll(() => {
  asSuperuser(`DROP DATABASE IF EXISTS ${database};`, "postgres");
});

it("renames formats, origins and findings, and nothing that somebody wrote", () => {
  asSuperuser(`CREATE DATABASE ${database} OWNER buketz_migrator;`, "postgres");
  asSuperuser("ALTER SCHEMA public OWNER TO buketz_migrator;");
  for (const file of files.slice(0, at)) {
    inContainer(
      `PGPASSWORD="$MIGRATOR_PASSWORD" psql -h 127.0.0.1 -U buketz_migrator -d ${database} -v ON_ERROR_STOP=1 -q --single-transaction -f -`,
      sqlOf(file),
    );
  }
  const id = "00000000-0000-4000-8000-000000000001";
  const other = "00000000-0000-4000-8000-000000000002";
  const own = `Buketz:${id}`;
  // What the rows refer to does not matter here, so nothing checks it.
  const unchecked = "SET session_replication_role = replica;";
  asSuperuser(`${unchecked}
INSERT INTO app.page_import (id, workspace_id, place_id, created_by, source, format, status, reconciliation, summary) VALUES
  ('${id}', '${id}', '${id}', '${id}', 'buketz-page', 'buketz-page', 'executed', '{"pages": {"source": 3, "buketz": 2}}', '{"changedInBuketz": 1}'),
  ('${other}', '${id}', '${id}', '${id}', 'buketz', 'markdown', 'executed', NULL, NULL);
INSERT INTO app.page_import_item (import_id, workspace_id, number, kind, path, title, result, comparison) VALUES
  ('${id}', '${id}', 1, 'page', 'a', 'changedInBuketz', '{"changes": [{"changedInBuketz": true, "to": "In Buketz"}]}', '{"changes": [{"changedInBuketz": false}]}');
INSERT INTO app.page_import_source (workspace_id, place_id, source, strips_root) VALUES ('${id}', '${id}', 'buketz-page', false);
INSERT INTO app.page_import_origin (workspace_id, place_id, source, kind, path, title, page_id) VALUES ('${id}', '${id}', 'buketz-page', 'page', 'a', 'T', '${id}');
INSERT INTO app.base_import (id, workspace_id, base_id, created_by, format, source, status) VALUES
  ('${id}', '${id}', '${id}', '${id}', 'buketz-base', '${own}', 'executed'),
  ('${other}', '${id}', '${id}', '${id}', 'csv', 'buketz:lager', 'executed');
INSERT INTO app.base_import_source (workspace_id, base_id, source) VALUES ('${id}', '${id}', '${own}');
INSERT INTO app.base_import_origin (workspace_id, base_id, source, kind, origin_id, table_id) VALUES ('${id}', '${id}', '${own}', 'table', 't', '${id}');
INSERT INTO app.task_import (workspace_id, project_id, created_by, source, format_version, task_count, comment_count, status, reconciliation) VALUES
  ('${id}', '${id}', '${id}', 'x', 1, 1, 0, 'executed', '{"tasks": {"source": 6, "buketz": 6}}');`);

  asSuperuser(`${unchecked}\nBEGIN;\n${sqlOf(files[at]!)}\nCOMMIT;`);

  expect(
    rows(
      "SELECT concat_ws('|', format, source, reconciliation, summary) FROM app.page_import ORDER BY id;",
    ),
  ).toEqual([
    'qatlas-one-page|qatlas-one-page|{"pages": {"here": 2, "source": 3}}|{"changedHere": 1}',
    "markdown|buketz",
  ]);
  expect(
    rows(
      "SELECT concat_ws('|', title, result, comparison) FROM app.page_import_item;",
    ),
  ).toEqual([
    'changedInBuketz|{"changes": [{"to": "In Buketz", "changedHere": true}]}|{"changes": [{"changedHere": false}]}',
  ]);
  expect(
    rows(
      "SELECT concat_ws('|', format, source) FROM app.base_import ORDER BY id;",
    ),
  ).toEqual([`qatlas-one-base|qatlas-one:${id}`, "csv|buketz:lager"]);
  expect(
    rows(`SELECT source FROM app.page_import_source UNION ALL SELECT source FROM app.page_import_origin
      UNION ALL SELECT source FROM app.base_import_source UNION ALL SELECT source FROM app.base_import_origin;`),
  ).toEqual([
    "qatlas-one-page",
    "qatlas-one-page",
    `qatlas-one:${id}`,
    `qatlas-one:${id}`,
  ]);
  expect(rows("SELECT reconciliation FROM app.task_import;")).toEqual([
    '{"tasks": {"here": 6, "source": 6}}',
  ]);
  expect(
    asSuperuser(
      `SELECT app.chat_search_text('[@A](buketz:account/${id}) [@B](qatlas-one:agent/${id})');`,
    ),
  ).toBe("@A @B");
}, 180_000);
