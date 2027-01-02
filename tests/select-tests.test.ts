import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { isChosen, plan, scopeOf } from "./select-tests";

const integration = tests("tests/integration");
const browser = tests("tests/browser");

function tests(folder: string) {
  return readdirSync(folder)
    .filter((name) => /\.(test|spec)\.ts$/.test(name))
    .map((name) => join(folder, name));
}

const sources = new Map(
  ["tests/integration", "tests/browser"].flatMap((folder) =>
    readdirSync(folder)
      .filter((name) => /\.tsx?$/.test(name))
      .map((name) => {
        const path = join(folder, name);
        return [path, readFileSync(path, "utf8")] as [string, string];
      }),
  ),
);

/** The names of the chosen tests, "all" for every one. */
function choose(changed: string[] | Record<string, string>) {
  const contents = Array.isArray(changed)
    ? Object.fromEntries(changed.map((path) => [path, ""]))
    : changed;
  const scope = scopeOf(
    Object.keys(contents),
    (path) => contents[path],
    sources,
  );
  if (!scope) return "all";
  return [...integration, ...browser].filter((path) => isChosen(path, scope));
}

const APART = [
  "tests/integration/zugriff-orte.test.ts",
  "tests/integration/permissions.test.ts",
  "tests/integration/workspaces-db.test.ts",
  "tests/integration/token-rights.test.ts",
  "tests/integration/api-grenzen.test.ts",
  "tests/browser/anmelden.spec.ts",
];

describe("the tests of a pull request", () => {
  it("are those of the changed area and those that keep workspaces and projects apart", () => {
    const chosen = choose(["src/lib/chat/messages.ts"]);
    expect(chosen).toEqual(expect.arrayContaining(APART));
    expect(chosen).toContain("tests/integration/chat-messages.test.ts");
    expect(chosen).toContain("tests/browser/chat.spec.ts");
    expect(chosen).not.toContain("tests/integration/bases-felder.test.ts");
    expect(chosen).not.toContain("tests/browser/bases.spec.ts");
  });

  it("always include the cost of a click", () => {
    for (const path of [
      "src/app/_ui/top-bar.tsx",
      "src/lib/chat/messages.ts",
      "src/lib/tasks/index.ts",
    ]) {
      expect(choose([path])).toContain("tests/browser/click-cost.spec.ts");
    }
  });

  it("are those of every changed area", () => {
    const chosen = choose([
      "src/app/(app)/workspaces/[id]/projekte/[projectId]/aufgaben/task-row.tsx",
      "src/lib/boards/index.ts",
      "docs/backup-and-restore.md",
    ]);
    expect(chosen).toContain("tests/integration/aufgaben-grundlagen.test.ts");
    expect(chosen).toContain("tests/browser/boards.spec.ts");
    expect(chosen).not.toContain("tests/integration/chat-messages.test.ts");
  });

  it("keep workspaces and projects apart even if only a text changes", () => {
    const chosen = choose(["docs/backup-and-restore.md"]);
    expect(chosen).toEqual(expect.arrayContaining(APART));
    expect(chosen).not.toContain("tests/browser/chat.spec.ts");
  });

  it.each([
    // No rule.
    "package-lock.json",
    "compose.yaml",
    "src/lib/something-new/index.ts",
    "tests/browser/unused-helper.ts",
    "tests/integration/proxy.mjs",
    "tests/integration/setup.ts",
    // Signing in, permissions and access.
    "src/proxy.ts",
    "src/lib/auth/server.ts",
    "src/lib/permissions/index.ts",
    "src/lib/shares/access.ts",
    "src/lib/api/route.ts",
    "src/lib/mcp/route.ts",
    "src/app/anmelden/page.tsx",
    "src/lib/places/members.ts",
    "src/lib/workspaces/external-access.ts",
    "src/lib/boards/guest-rules.ts",
    "src/collab/access.ts",
    "src/app/api/v1/projects/[projectId]/groups/route.ts",
    "src/app/(app)/workspaces/[id]/rollen/actions.ts",
    // The check itself.
    ".github/workflows/full-check.yml",
    ".github/scripts/verdict.sh",
    "tests/select-tests.ts",
    "tests/integration-split.ts",
    "tests/integration/stack.ts",
    "vitest.integration.config.ts",
  ])("are all for %s", (path) => {
    const chosen = choose(["src/lib/chat/messages.ts", path]);
    if (chosen === "all") return;
    // stack.ts is used by every integration test.
    expect(chosen).toEqual(expect.arrayContaining(integration));
  });

  it("include a changed test and the tests that use a changed file of the tests", () => {
    expect(choose(["tests/integration/gantt.test.ts"])).toContain(
      "tests/integration/gantt.test.ts",
    );
    const chosen = choose(["tests/integration/suche-daten.ts"]);
    expect(chosen).toContain("tests/integration/suche-seiten.test.ts");
    expect(chosen).not.toContain("tests/integration/gantt.test.ts");
  });

  it("include those that read the examples of webhooks", () => {
    expect(choose(["tests/compat/webhooks/v1.json"])).toContain(
      "tests/integration/automatisierung-webhooks.test.ts",
    );
  });

  it("include a test without an area every time", () => {
    const scope = scopeOf(["docs/a.md"], () => "", sources);
    expect(isChosen("tests/integration/brand-new.test.ts", scope)).toBe(true);
  });
});

describe("the tests of a migration", () => {
  const migrate = (sql: string) =>
    choose({ "db/migrations/V209901010000__change.sql": sql });

  it("are those of the tables and functions it changes", () => {
    const chosen = migrate(`
      -- ALTER TABLE app.base ADD COLUMN x int;
      ALTER TABLE app.chat_channel ADD COLUMN topic text;
      CREATE OR REPLACE FUNCTION app.tell_of_chat_message() RETURNS void AS $$
      BEGIN
        INSERT INTO app.job (type) VALUES ('x');
      END $$ LANGUAGE plpgsql;`);
    expect(chosen).toContain("tests/integration/chat-messages.test.ts");
    expect(chosen).not.toContain("tests/integration/bases-felder.test.ts");
  });

  it("are still those of its area with a policy on a new table", () => {
    const chosen = migrate(`
      CREATE TABLE app.task_note (id uuid);
      GRANT SELECT ON app.task_note TO buketz_app;
      CREATE POLICY task_note_read ON app.task_note USING (true);`);
    expect(chosen).not.toBe("all");
    expect(chosen).toContain("tests/integration/aufgaben-grundlagen.test.ts");
  });

  it.each([
    "CREATE POLICY chat_read ON app.chat_channel USING (true);",
    "CREATE OR REPLACE FUNCTION app.has_place_permission() RETURNS boolean AS $$ $$;",
    "ALTER TABLE app.workspace_member ADD COLUMN x int;",
    "ALTER TABLE app.something_new ADD COLUMN x int;",
    "SELECT 1;",
    "DROP POLICY IF EXISTS chat_read ON app.chat_channel;",
    "GRANT SELECT ON app.chat_channel TO buketz_app;",
    "ALTER TABLE app.task ADD x int; REVOKE EXECUTE ON FUNCTION app.list_tasks() FROM PUBLIC;",
    "ALTER TABLE app.chat_channel DISABLE ROW LEVEL SECURITY;",
    "DO $$ BEGIN ALTER TABLE app.auth_user ADD x int; END $$;",
  ])("are all for %s", (sql) => {
    expect(migrate(sql)).toBe("all");
  });
});

describe("the jobs of a selection", () => {
  it("are as many as its time needs, and at least one", () => {
    expect(plan([], [])).toEqual({ integration: [1], browser: [1] });
    expect(plan(integration, browser)).toEqual({
      integration: [1, 2, 3, 4, 5, 6, 7],
      browser: [1, 2],
    });
  });
});

it("runs every test without a base commit", () => {
  const out = execFileSync("node", ["tests/select-tests.ts", ""], {
    encoding: "utf8",
    env: { ...process.env, GITHUB_OUTPUT: "" },
  });
  expect(out).toContain(
    `${integration.length} of ${integration.length} integration`,
  );
  expect(out).toContain(`${browser.length} of ${browser.length} browser`);
});
