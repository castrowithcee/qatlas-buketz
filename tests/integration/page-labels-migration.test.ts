import { randomBytes, randomUUID } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, expect, it } from "vitest";
import { compose } from "./stack";

// The migrations that turn page types into labels, in a database of its own that has pages already.
const database = `labels_${randomBytes(4).toString("hex")}`;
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
/** Those from the first up to but without the second. */
const migrate = (from: number, to: number) => {
  for (const file of files.slice(from, to)) {
    inContainer(
      `PGPASSWORD="$MIGRATOR_PASSWORD" psql -h 127.0.0.1 -U buketz_migrator -d ${database} -v ON_ERROR_STOP=1 -q --single-transaction -f -`,
      readFileSync(join(directory, file), "utf8"),
    );
  }
};

afterAll(() => {
  asSuperuser(`DROP DATABASE IF EXISTS ${database};`, "postgres");
});

it("makes a label of every type but the one that nobody chose", () => {
  asSuperuser(`CREATE DATABASE ${database} OWNER buketz_migrator;`, "postgres");
  asSuperuser("ALTER SCHEMA public OWNER TO buketz_migrator;");
  migrate(0, named("page_types_become_labels"));

  const [used, renamed] = [randomUUID(), randomUUID()];
  const place = { used: randomUUID(), renamed: randomUUID() };
  const type = {
    report: randomUUID(),
    same: randomUUID(),
    off: randomUUID(),
    twin: randomUUID(),
    note: randomUUID(),
    woken: randomUUID(),
  };
  const label = {
    off: randomUUID(),
    on: randomUUID(),
    asleep: randomUUID(),
  };
  const page = Object.fromEntries(
    ["plain", "report", "same", "off", "note", "locked", "late"].map((name) => [
      name,
      randomUUID(),
    ]),
  );
  const first = (workspace: string) =>
    `(SELECT id FROM app.page_type WHERE workspace_id = '${workspace}' AND name = 'Notiz' ORDER BY created_at LIMIT 1)`;
  const add = (name: string, of: string, at = place.used, ws = used) => `BEGIN;
INSERT INTO app.page (id, workspace_id, place_id, position, title, type_id, protection)
  VALUES ('${page[name]}', '${ws}', '${at}', 1, '${name}', ${of}, '${name === "locked" ? "locked" : "none"}');
INSERT INTO app.page_version (page_id, workspace_id, number, title, type_id) SELECT id, workspace_id, 1, title, type_id FROM app.page WHERE id = '${page[name]}';
COMMIT;`;
  asSuperuser(`INSERT INTO app.workspace (id, name) VALUES ('${used}', 'Benutzt');
INSERT INTO app.workspace (id, name) VALUES ('${renamed}', 'Umbenannt');
UPDATE app.page_type SET created_at = now() - interval '1 day', position = 9 WHERE workspace_id = '${used}';
UPDATE app.page_type SET created_at = now() - interval '1 day', name = 'Seite' WHERE workspace_id = '${renamed}';
INSERT INTO app.page_type (id, workspace_id, name, position, active) VALUES
  ('${type.report}', '${used}', 'Bericht', 2, true), ('${type.same}', '${used}', ' protokoll', 3, true),
  ('${type.off}', '${used}', 'Alt', 4, false), ('${type.twin}', '${used}', 'bericht', 1, false),
  ('${type.note}', '${used}', 'Notiz', 5, true), ('${type.woken}', '${used}', 'Stil', 6, true);
INSERT INTO app.label (id, workspace_id, name, position, color, active) VALUES
  ('${label.off}', '${used}', 'PROTOKOLL', 1, 'red', false), ('${label.on}', '${used}', 'Protokoll', 2, 'blue', true),
  ('${label.asleep}', '${used}', 'Stil', 2.5, 'red', false);
INSERT INTO app.teamspace (id, workspace_id, name) VALUES ('${place.used}', '${used}', 'T'), ('${place.renamed}', '${renamed}', 'T');
${add("plain", first(used))}
${add("report", `'${type.report}'`)}
${add("same", `'${type.same}'`)}
${add("off", `'${type.off}'`)}
${add("note", `'${type.note}'`)}
${add("locked", `'${type.twin}'`)}`);
  const pages = () =>
    asSuperuser(
      `SELECT string_agg(concat_ws('|', id, version, title_version, titled_at), ',' ORDER BY id) FROM app.page WHERE title NOT IN ('late', 'note');
SELECT string_agg(e::text, ',' ORDER BY object_id) FROM app.search_entry e WHERE kind = 'page' AND title NOT IN ('late', 'note');
SELECT COALESCE(sum(last_seq), 0) FROM app.change_head;`,
    );
  const before = pages();

  migrate(named("page_types_become_labels"), named("page_labels_fill"));
  // An older version of the app goes on while the pages are filled in.
  asSuperuser(add("late", `'${type.report}'`));
  asSuperuser(
    `UPDATE app.page SET type_id = '${type.off}' WHERE id = '${page.note}';`,
  );
  migrate(named("page_labels_fill"), named("page_labels_checked") + 1);

  expect(
    asSuperuser(
      `SELECT name || ' ' || color || ' ' || active || ' ' || position FROM app.label WHERE workspace_id = '${used}' ORDER BY position;`,
    ).split("\n"),
  ).toEqual([
    "PROTOKOLL red false 1",
    "Protokoll blue true 2",
    // Its type is active, so it can still be chosen.
    "Stil red true 2.5",
    "Bericht gray true 3.5",
    "Notiz gray true 4.5",
    "Alt gray false 5.5",
  ]);
  const typesOf = (workspace: string) =>
    asSuperuser(
      `SELECT t.name || ':' || COALESCE(l.name, '-') FROM app.page_type t LEFT JOIN app.label l ON l.id = t.label_id
        WHERE t.workspace_id = '${workspace}' ORDER BY t.position;`,
    ).split("\n");
  expect(typesOf(used)).toEqual([
    "bericht:Bericht",
    "Bericht:Bericht",
    " protokoll:Protokoll",
    "Alt:Alt",
    "Notiz:Notiz",
    "Stil:Stil",
    "Notiz:-",
  ]);
  // Somebody gave it a name, so it was chosen.
  expect(typesOf(renamed)).toEqual(["Seite:Seite"]);
  expect(
    asSuperuser(
      `SELECT p.title || ':' || COALESCE(string_agg(l.name, ','), '-') FROM app.page p
         LEFT JOIN app.page_label x ON x.page_id = p.id LEFT JOIN app.label l ON l.id = x.label_id
        GROUP BY p.id ORDER BY p.title;`,
    ).split("\n"),
  ).toEqual([
    "late:Bericht",
    "locked:Bericht",
    "note:Alt",
    "off:Alt",
    "plain:-",
    "report:Bericht",
    "same:Protokoll",
  ]);
  // Nobody changed a page, so nothing else tells of it.
  expect(pages()).toBe(before);
  expect(
    asSuperuser(
      "SELECT count(*) FROM app.page_version WHERE label_ids IS NOT NULL;",
    ),
  ).toBe("0");
  expect(
    asSuperuser(
      "SELECT bool_and(convalidated) FROM pg_constraint WHERE conrelid = 'app.page_label'::regclass;",
    ),
  ).toBe("t");

  // From now on a workspace begins without a page type.
  const later = randomUUID();
  asSuperuser(
    `INSERT INTO app.workspace (id, name) VALUES ('${later}', 'Neu');`,
  );
  expect(
    asSuperuser(
      `SELECT (SELECT count(*) FROM app.page_type WHERE workspace_id = '${later}')
           || ' ' || (SELECT count(*) FROM app.label WHERE workspace_id = '${later}');`,
    ),
  ).toBe("0 0");
}, 180_000);
