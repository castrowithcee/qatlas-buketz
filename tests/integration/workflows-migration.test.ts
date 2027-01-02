import { randomBytes, randomUUID } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, expect, it } from "vitest";
import { workflowOfRule, type AnyRule } from "@/lib/automations/as-workflow";
import { BASE_RULES, PROJECT_RULES, SAMPLE_IDS } from "./rule-samples";
import { compose } from "./stack";

// The migration that makes workflows of the rules, in a database of its own that has one of every kind.
const database = `workflows_${randomBytes(4).toString("hex")}`;
const directory = join(process.cwd(), "db/migrations");
const versionOf = (file: string) => Number(/^V(\d+)__/.exec(file)![1]);
const files = readdirSync(directory).sort(
  (a, b) => versionOf(a) - versionOf(b),
);
const at = files.findIndex((file) => file.endsWith("__workflows.sql"));

const inContainer = (command: string, input: string) =>
  compose(["exec", "-T", "db", "sh", "-c", command], { input });
const asSuperuser = (statements: string, name = database) =>
  inContainer(
    `psql -h 127.0.0.1 -U postgres -d ${name} -v ON_ERROR_STOP=1 -tAq -f -`,
    statements,
  ).trim();
/** Each in its transaction. */
const migrate = (chosen: string[]) =>
  inContainer(
    `PGPASSWORD="$MIGRATOR_PASSWORD" psql -h 127.0.0.1 -U buketz_migrator -d ${database} -v ON_ERROR_STOP=1 -q -f - > /dev/null`,
    chosen
      .map(
        (file) =>
          `BEGIN;\n${readFileSync(join(directory, file), "utf8")}\nCOMMIT;`,
      )
      .join("\n"),
  );

const [table] = SAMPLE_IDS;
const ws = randomUUID();
const [account, token, project, base, task] = Array.from({ length: 5 }, () =>
  randomUUID(),
) as [string, string, string, string, string];
/** A button takes one rule, so each rule has a field of its own. */
const rules = [...PROJECT_RULES, ...BASE_RULES].map((sample) => {
  const rule = structuredClone(sample);
  if ("fieldId" in rule.trigger) rule.trigger.fieldId = randomUUID();
  return { id: randomUUID(), rule: rule as AnyRule };
});
const quoted = (value: string | null) =>
  value === null ? "NULL" : `'${value.replaceAll("'", "''")}'`;

/** The row of a rule as it was before. Every third one is halted, every fifth one is from an agent. */
function rowOf({ id, rule }: (typeof rules)[number], index: number) {
  const { type, tableId, field, fieldId, comparison, value } =
    rule.trigger as Record<string, string | undefined>;
  const values = [
    id,
    ws,
    tableId ? base : project,
    account,
    type!,
    tableId ?? null,
    field ?? fieldId ?? null,
    tableId && value !== undefined ? (comparison ?? "eq") : null,
    value === undefined ? null : JSON.stringify(value),
    JSON.stringify(rule.action),
    index % 3 === 0 ? "2026-12-30T10:00:00Z" : null,
    index % 3 === 0 ? "field_unavailable" : null,
    index % 5 === 0 ? token : null,
    index % 5 === 0 ? "Automat" : null,
  ].map(quoted);
  return `(${[...values, 1 + (index % 4), "'2026-12-29T10:00:00Z'"].join(", ")})`;
}

afterAll(() => {
  asSuperuser(`DROP DATABASE IF EXISTS ${database} WITH (FORCE);`, "postgres");
});

beforeAll(() => {
  asSuperuser(`CREATE DATABASE ${database} OWNER buketz_migrator;`, "postgres");
  asSuperuser("ALTER SCHEMA public OWNER TO buketz_migrator;");
  migrate(files.slice(0, at));
  asSuperuser(`INSERT INTO app.auth_user (id, name, email, email_verified) VALUES ('${account}', 'A', '${account}@qatlas-one.test', true);
INSERT INTO app.api_token (id, user_id, name, token_hash, prefix) VALUES ('${token}', '${account}', 'Automat', 'x', 'x');
INSERT INTO app.workspace (id, name) VALUES ('${ws}', 'W');
INSERT INTO app.project (id, workspace_id, name) VALUES ('${project}', '${ws}', 'P');
INSERT INTO app.base (id, workspace_id, name) VALUES ('${base}', '${ws}', 'B');
INSERT INTO app.base_table (id, workspace_id, base_id, name, position) VALUES ('${table}', '${ws}', '${base}', 'T', 1);
INSERT INTO app.automation (id, workspace_id, place_id, account_id, trigger_type, table_id, trigger_field,
  trigger_comparison, trigger_value, action, paused_at, pause_reason, token_id, token_name, version, active_since)
VALUES ${rules.map(rowOf).join(",\n")};
INSERT INTO app.automation_run (automation_id, workspace_id, object_type, object_id, occasion, happened_at, status, finished_at)
  SELECT id, workspace_id, 'task', '${task}', 'day:2026-12-31', now(), s.status, CASE s.status WHEN 'done' THEN now() END
    FROM app.automation, (VALUES ('waiting', 1), ('done', 2)) s (status, rest) WHERE version = s.rest;`);
}, 180_000);

it("keeps what every rule does, and when", () => {
  const state = () =>
    asSuperuser(`SELECT jsonb_build_array(id, place_id, account_id, token_id, token_name, trigger_type, table_id,
       trigger_field, trigger_comparison, trigger_value, watches, action, paused_at, pause_reason, active_since, version,
       created_at) FROM app.automation ORDER BY id;
SELECT r FROM app.automation_run r ORDER BY r.seq;`).split("\n");
  const before = state();
  const runs = rules.filter((_, index) => index % 4 < 2).length;
  expect(before).toHaveLength(rules.length + runs);

  migrate(files.slice(at, at + 1));
  expect(state()).toEqual(before);

  const published = new Map(
    asSuperuser("SELECT id, published FROM app.automation;")
      .split("\n")
      .map((line) => [line.slice(0, 36), JSON.parse(line.slice(37))]),
  );
  for (const { id, rule } of rules) {
    expect(published.get(id), JSON.stringify(rule)).toEqual(
      workflowOfRule(rule),
    );
  }
  // Of one that was changed since, nobody knows when.
  expect(
    asSuperuser(`SELECT DISTINCT published_number, published_by = account_id, published_by_token IS NOT DISTINCT FROM token_id,
       (published_at = created_at) IS TRUE = (version = 1), draft IS NULL, name = '' FROM app.automation;
SELECT count(*) FROM app.automation_version;`).split("\n"),
  ).toEqual(["1|t|t|t|t|t", "0"]);
});
