import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import type { Page, Request } from "@playwright/test";
import { baseUrl, compose, psql } from "../integration/stack";
import { expect, hydrated, sql, test, type Member } from "./fixtures";

// What one click on a link costs in the core flows. Only counts that a slow runner does not change.
//
// Transactions and statements are read from the statement log of the database, only those of the app: worker, collab
// and the tests stay out of them, and nothing arrives late as in the statistics.

type Cost = {
  transactions: number;
  /** Also tells a loop within one transaction. */
  statements: number;
  requests: number;
  bytes: number;
};

/**
 * Raise a limit only with the reason in the pull request, lower it when a flow has become cheaper for good. Links are
 * fetched ahead as the load allows, each with its own transactions, so the limits leave room for some requests more.
 */
const LIMITS = {
  project: {
    transactions: 285,
    statements: 550,
    requests: 66,
    bytes: 155_000,
  },
  task: { transactions: 45, statements: 128, requests: 8, bytes: 15_000 },
  page: { transactions: 42, statements: 118, requests: 7, bytes: 9_000 },
  base: { transactions: 235, statements: 620, requests: 36, bytes: 50_000 },
  myTasks: {
    transactions: 265,
    statements: 465,
    requests: 64,
    bytes: 140_000,
  },
  chat: { transactions: 35, statements: 70, requests: 7, bytes: 5_000 },
  quickSearch: {
    transactions: 18,
    statements: 40,
    requests: 4,
    bytes: 1_500,
  },
} satisfies Record<string, Cost>;

/** Enough that a query for every row shows. */
const ROWS = 25;
/** The least of these counts, so that work which only happens to fall into one click does not. */
const CLICKS = 2;
const QUIET_MS = 500;

type Flow = {
  name: keyof typeof LIMITS;
  start: string;
  /** Shows that the start page is there. */
  ready: string;
  link: string;
  /** Waits until what the click asked for is on the screen. */
  arrived: (page: Page) => Promise<void>;
};

const docker = (args: string[]) => {
  const result = spawnSync("docker", args, {
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });
  expect(result.status, result.stderr).toBe(0);
  return result;
};

/** A line in the log of the database that the test itself puts there. */
function mark() {
  const text = `click-cost-${randomUUID()}`;
  psql("postgres", `SELECT '${text}'`);
  return text;
}

/** What connections from these addresses ran between the two marks. */
async function ranBetween(
  database: string,
  addresses: Set<string>,
  since: string,
  [from, to]: [string, string],
) {
  let lines: string[] = [];
  // PostgreSQL writes to stderr, and Docker takes a moment to have it.
  await expect
    .poll(() => {
      lines = docker(["logs", "--since", since, database]).stderr.split("\n");
      return [from, to].every((text) =>
        lines.some((line) => line.includes(text)),
      );
    })
    .toBe(true);
  const window = lines.slice(
    lines.findIndex((line) => line.includes(from)),
    lines.findIndex((line) => line.includes(to)),
  );
  const ran = window.flatMap((line) => {
    const found = /^<(\S+) (\S+)> LOG: +(?:statement|execute )/.exec(line);
    return found && addresses.has(found[1]!) ? [`${found[1]} ${found[2]}`] : [];
  });
  return { transactions: new Set(ran).size, statements: ran.length };
}

/** The requests of the page; a stream of events never ends and is not waited for. */
function watch(page: Page) {
  const pending = new Set<Request>();
  let last = Date.now();
  let record: Request[] | undefined;
  page.on("request", (request) => {
    last = Date.now();
    record?.push(request);
    if (request.resourceType() !== "eventsource") pending.add(request);
  });
  const ended = (request: Request) => {
    last = Date.now();
    pending.delete(request);
  };
  page.on("requestfinished", ended);
  page.on("requestfailed", ended);
  return {
    forget: () => pending.clear(),
    quiet: () =>
      expect
        .poll(() => pending.size === 0 && Date.now() - last >= QUIET_MS, {
          intervals: [100],
        })
        .toBe(true),
    start: () => void (record = []),
    async stop() {
      // The files of the build depend on what the browser still has, not on the click.
      const asked = record!.filter((request) => {
        const url = new URL(request.url());
        return (
          url.origin === new URL(baseUrl).origin &&
          !url.pathname.startsWith("/_next/static/")
        );
      });
      record = undefined;
      let bytes = 0;
      for (const request of asked) {
        if (request.resourceType() === "eventsource") continue;
        if (!(await request.response()) || request.failure()) continue;
        bytes += (await request.sizes()).responseBodySize;
      }
      return { requests: asked.length, bytes };
    },
  };
}

const shows = (text: string) => async (page: Page) => {
  await expect(
    page.getByText(text, { exact: true }).filter({ visible: true }).first(),
  ).toBeVisible();
};

/** Every core flow with its data: a list with many rows on the way or at the end. */
function seed({ userId, workspace, project, addTask }: Member): Flow[] {
  const number = (n: number) => String(n).padStart(2, "0");
  const numbers = Array.from({ length: ROWS }, (_, at) => number(at + 1));
  const tasks = numbers.map((n) => addTask(`Aufgabe ${n}`, { own: true }));

  const pageIds = numbers.map(() => randomUUID());
  const text = numbers.map((n) => `Absatz ${n}`).join("\n\n");

  const [base, table, field] = [randomUUID(), randomUUID(), randomUUID()];
  const at = `'${workspace.id}', '${base}', '${table}'`;

  sql(`BEGIN;
SELECT set_config('buketz.acting_account', '${userId}', true);
INSERT INTO app.page (id, workspace_id, place_id, position, title, created_by) VALUES
  ${pageIds.map((id, i) => `('${id}', '${workspace.id}', '${project.id}', ${i + 1}, 'Seite ${numbers[i]}', '${userId}')`).join(",")};
INSERT INTO app.page_version (page_id, workspace_id, number, title, content)
  SELECT id, workspace_id, 1, title, '${text}' FROM app.page WHERE workspace_id = '${workspace.id}';
INSERT INTO app.base (id, workspace_id, name) VALUES ('${base}', '${workspace.id}', 'Lager');
INSERT INTO app.place_member (place_id, workspace_id, kind, user_id, role_id) VALUES
  ('${base}', '${workspace.id}', 'base', '${userId}', (SELECT id FROM app.role WHERE workspace_id IS NULL AND key = 'project_editor'));
INSERT INTO app.base_table (id, workspace_id, base_id, name, position) VALUES ('${table}', '${workspace.id}', '${base}', 'Geräte', 1);
INSERT INTO app.base_field (id, workspace_id, base_id, table_id, name, type, position) VALUES ('${field}', ${at}, 'Name', 'text', 1);
INSERT INTO app.base_entry (id, workspace_id, base_id, table_id, doc, position)
  SELECT gen_random_uuid(), ${at}, jsonb_build_object('${field}', 'Posten ' || lpad(n::text, 2, '0')), n
    FROM generate_series(1, ${ROWS}) n;
SELECT app.write_chat_message(gen_random_uuid(), c.id, 'Nachricht ' || lpad(n::text, 2, '0'))
  FROM app.chat_channel c, generate_series(1, ${ROWS}) n
 WHERE c.workspace_id = '${workspace.id}' AND c.is_general;
COMMIT;`);

  const root = `/workspaces/${workspace.id}`;
  const overview = { start: `${root}/projekte`, ready: project.name };
  const inProject = { start: project.path, ready: `Aufgabe ${number(ROWS)}` };
  const pagePath = `${project.path}/dokumentation/${pageIds[0]}`;
  const basePath = `${root}/bases/${base}`;
  const link = (href: string) => `a[href="${href}"], a[href^="${href}?"]`;
  const onPath = (url: string) => async (page: Page) => {
    await expect(page).toHaveURL((now) => now.pathname.startsWith(url));
  };
  const opens = (url: string, text: string) => async (page: Page) => {
    await onPath(url)(page);
    await shows(text)(page);
  };
  return [
    {
      name: "project",
      ...overview,
      link: link(project.path),
      arrived: opens(project.path, `Aufgabe ${number(ROWS)}`),
    },
    {
      name: "task",
      ...inProject,
      link: link(tasks[0]!),
      async arrived(page) {
        await onPath(tasks[0]!)(page);
        await expect(
          page
            .getByRole("dialog", { name: "Aufgabe", exact: true })
            .getByRole("heading", { name: "Aufgabe 01" }),
        ).toBeVisible();
      },
    },
    {
      name: "page",
      start: `${project.path}/dokumentation`,
      ready: "Seite 01",
      link: link(pagePath),
      arrived: opens(pagePath, `Absatz ${number(ROWS)}`),
    },
    {
      name: "base",
      start: `${root}/bases`,
      ready: "Lager",
      link: link(basePath),
      arrived: opens(basePath, `Posten ${number(ROWS)}`),
    },
    {
      name: "myTasks",
      ...overview,
      link: link(`${root}/aufgaben`),
      arrived: opens(`${root}/aufgaben`, `Aufgabe ${number(ROWS)}`),
    },
    {
      name: "chat",
      ...overview,
      link: link(`${root}/chat`),
      async arrived(page) {
        await onPath(`${root}/chat`)(page);
        await expect(page.getByRole("log")).toContainText(
          `Nachricht ${number(ROWS)}`,
        );
      },
    },
    {
      name: "quickSearch",
      ...inProject,
      link: link("/suche"),
      async arrived(page) {
        await expect(
          page.getByRole("combobox", { name: "Alles durchsuchen" }),
        ).toBeFocused();
      },
    },
  ];
}

test("a click in the core flows stays within its limits", async ({
  browserName,
  page,
  member,
}) => {
  // The counts are those of the server, one browser tells them.
  test.skip(browserName !== "chromium");
  test.setTimeout(300_000);

  const flows = seed(member);
  await member.signIn();
  const database = compose(["ps", "-q", "db"]).trim();
  const addresses = new Set(
    docker([
      "inspect",
      "-f",
      "{{range .NetworkSettings.Networks}}{{.IPAddress}} {{end}}",
      compose(["ps", "-q", "app"]).trim(),
    ])
      .stdout.trim()
      .split(/\s+/),
  );
  const requests = watch(page);
  const costs = new Map<Flow["name"], Cost>();

  try {
    psql("postgres", "ALTER SYSTEM SET log_statement = 'all'");
    psql("postgres", "ALTER SYSTEM SET log_line_prefix = '<%h %v> '");
    psql("postgres", "SELECT pg_reload_conf()");

    for (const flow of flows) {
      const runs: Cost[] = [];
      for (let run = 0; run < CLICKS; run++) {
        // A fresh load each time: otherwise the router answers a repeated click from what it kept.
        requests.forget();
        await page.goto(flow.start);
        await shows(flow.ready)(page);
        const link = page.locator(flow.link).filter({ visible: true }).first();
        await hydrated(link);
        // What is loaded ahead of the click does not belong to it.
        await requests.quiet();

        const since = new Date(Date.now() - 1_000).toISOString();
        const from = mark();
        requests.start();
        await link.click();
        await flow.arrived(page);
        await requests.quiet();
        const to = mark();
        runs.push({
          ...(await requests.stop()),
          ...(await ranBetween(database, addresses, since, [from, to])),
        });
      }
      const least = (key: keyof Cost) => Math.min(...runs.map((it) => it[key]));
      const cost = {
        transactions: least("transactions"),
        statements: least("statements"),
        requests: least("requests"),
        bytes: least("bytes"),
      };
      costs.set(flow.name, cost);
      const limit = LIMITS[flow.name];
      console.log(
        `click-cost ${flow.name}: transactions=${cost.transactions}/${limit.transactions} statements=${cost.statements}/${limit.statements} requests=${cost.requests}/${limit.requests} bytes=${cost.bytes}/${limit.bytes}`,
      );
    }
  } finally {
    psql("postgres", "ALTER SYSTEM RESET log_statement");
    psql("postgres", "ALTER SYSTEM RESET log_line_prefix");
    psql("postgres", "SELECT pg_reload_conf()");
  }

  // Otherwise a log that cannot be read would pass every limit.
  expect(costs.get("project")!.transactions).toBeGreaterThan(0);
  const over = [...costs].flatMap(([name, cost]) =>
    (Object.keys(cost) as (keyof Cost)[])
      .filter((key) => cost[key] > LIMITS[name][key])
      .map((key) => `${name}: ${key} ${cost[key]} > ${LIMITS[name][key]}`),
  );
  expect(over).toEqual([]);
});
