// Times clicks in the delivered app, in Chromium, against a running compose stack. The probe runs in the
// page, put there by Playwright; the product holds nothing of it. Run by .github/scripts/measure-click-times.sh.
//
//   node tests/load/click-times.ts <build> few|large   (in the directory of the measured stack, its env set)
//   node tests/load/click-times.ts report              (the table of everything in CLICK_TIMES_RESULTS)
//
// "few": a workspace of its own with one project of 25 tasks. "large": the data of "measure.ts fill", 200000
// objects, half tasks and half pages, in 2000 projects. The measuring account is account 1 of fill, which is
// in all of them, so the sidebar carries them all. Project 1, which is measured, holds one in 40 of them.
// Both get the same few objects of their own for the other flows: a page, a base, a teamspace with pages,
// a board, files and chat messages.
import { spawnSync } from "node:child_process";
import { createHash, createHmac, randomBytes } from "node:crypto";
import { appendFileSync, readFileSync } from "node:fs";
import { chromium, type BrowserContext, type Page } from "@playwright/test";

const WARMUPS = 2;
const REPEATS = Number(process.env.CLICK_TIMES_REPEATS ?? 10);
const DELAYS = [0, 100];
const TARGETS = { reaction: 100, content: 300 };
const LIMIT_MS = 30_000;
/** By then the stream of changes has begun, and the one refresh that follows is over. */
const SETTLED_MS = 1_500;
const ROWS = 25;

type Size = "few" | "large";
type Timing = { reaction: number; content: number };
type Result = {
  build: string;
  size: Size;
  delay: number;
  flow: string;
  /** Empty: not measured. */
  samples: Timing[];
};

/** What shows that everything asked for is on the screen. A loading view must not satisfy it. */
type Done = {
  /** Exact pathname, or its beginning with "*" at the end. */
  path?: string;
  /** Where to look, by default the main area. */
  scope?: string;
  selector?: string;
  /** Only elements whose href matches count. */
  href?: string;
  text?: string;
  /** A heading in the scope holds the text of the clicked link. */
  heading?: boolean;
};

type Flow = {
  name: string;
  start: string;
  /** Selector of the link that is clicked. */
  link: string;
  /** What happens between the start page and the measured click. */
  prepare?: (page: Page) => Promise<void>;
  done: Done;
};

// ---------------------------------------------------------------------------------------------------- stack

function docker(args: string[], input?: string) {
  const result = spawnSync("docker", args, {
    encoding: "utf8",
    input,
    maxBuffer: 32 * 1024 * 1024,
  });
  if (result.status !== 0) {
    throw new Error(
      `docker ${args.slice(0, 3).join(" ")} failed: ${result.stderr}`,
    );
  }
  return result.stdout.trim();
}

function database(sql: string) {
  const container = docker(["compose", "ps", "-q", "db"]);
  return docker(
    [
      "exec",
      "-i",
      container,
      "sh",
      "-c",
      'psql -h 127.0.0.1 -U postgres -d "$POSTGRES_DB" -v ON_ERROR_STOP=1 -tAq -f -',
    ],
    sql,
  );
}

// ---------------------------------------------------------------------------------------------------- data

/** The ids of "measure.ts fill", and of what this script adds. The API accepts only real UUIDs. */
const id = (kind: string, n: number) =>
  createHash("md5")
    .update(kind + n)
    .digest("hex")
    .replace(/^(.{8})(.{4}).(.{3}).(.{3})/, "$1-$2-4$3-8$4-");

const numbers = Array.from({ length: ROWS }, (_, at) =>
  String(at + 1).padStart(2, "0"),
);

function seed(size: Size) {
  const large = size === "large";
  const workspace = id(large ? "workspace" : "click workspace", 1);
  const user = id(large ? "account" : "click account", 1);
  const project = id(large ? "place" : "click place", 1);
  const page = id("click page", 1);
  const base = id("click base", 1);
  const table = id("click table", 1);
  const field = id("click field", 1);
  const teamspace = id("click teamspace", 1);
  const ids = { workspace, user, project, page, base, teamspace };
  if (
    database(`SELECT count(*) FROM app.base WHERE id = '${base}'`) !== "0" // a reused volume
  ) {
    return ids;
  }

  const role = (key: string) =>
    `(SELECT id FROM app.role WHERE workspace_id IS NULL AND key = '${key}')`;
  const member = (place: string, kind: string) =>
    `INSERT INTO app.place_member (place_id, workspace_id, kind, user_id, role_id) VALUES ('${place}', '${workspace}', '${kind}', '${user}', ${role("project_editor")});`;
  const text = numbers.map((n) => `Paragraph ${n}`).join("\n\n");

  if (!large) {
    database(`BEGIN;
INSERT INTO app.auth_user (id, name, email, email_verified) VALUES ('${user}', 'Measure', '${user}@measure.test', true);
INSERT INTO app.workspace (id, name) VALUES ('${workspace}', 'Measured workspace');
INSERT INTO app.workspace_member (workspace_id, user_id, role_id) VALUES ('${workspace}', '${user}', ${role("member")});
INSERT INTO app.project (id, workspace_id, name) VALUES ('${project}', '${workspace}', 'Measured project');
INSERT INTO app.project_member (project_id, workspace_id, user_id, role_id) VALUES ('${project}', '${workspace}', '${user}', ${role("project_editor")});
COMMIT;`);
    for (const n of numbers) {
      database(`BEGIN;
WITH placed AS (
  INSERT INTO app.task_project (task_id, project_id, workspace_id) VALUES ('${id("click task", Number(n))}', '${project}', '${workspace}') RETURNING task_id)
INSERT INTO app.task (id, workspace_id, title, status_id, assignee_id)
  SELECT task_id, '${workspace}', 'Task ${n}', (SELECT id FROM app.task_status WHERE workspace_id = '${workspace}' AND category = 'open' ORDER BY position LIMIT 1), '${user}' FROM placed;
COMMIT;`);
    }
  } else {
    // "fill" runs without triggers, so what they would have made for the workspace is missing.
    database(`INSERT INTO app.workspace_setting (workspace_id) VALUES ('${workspace}') ON CONFLICT DO NOTHING;
INSERT INTO app.chat_channel (workspace_id, kind, is_general, name) VALUES ('${workspace}', 'open', true, 'allgemein') ON CONFLICT DO NOTHING;
BEGIN;
SET LOCAL session_replication_role = replica;
INSERT INTO app.chat_channel_member (channel_id, workspace_id, user_id)
  SELECT id, workspace_id, '${user}' FROM app.chat_channel WHERE workspace_id = '${workspace}' AND is_general
  ON CONFLICT DO NOTHING;
UPDATE app.task SET assignee_id = '${user}' WHERE id IN (
  SELECT t.id FROM app.task t JOIN app.task_project p ON p.task_id = t.id JOIN app.task_status s ON s.id = t.status_id
   WHERE p.project_id = '${project}' AND s.category = 'open' AND t.deleted_at IS NULL ORDER BY t.id LIMIT ${ROWS});
COMMIT;`);
  }

  database(`BEGIN;
SELECT set_config('buketz.acting_account', '${user}', true);
INSERT INTO app.page (id, workspace_id, place_id, position, title, created_by) VALUES
  ('${page}', '${workspace}', '${project}', 1, 'Measured page', '${user}');
INSERT INTO app.page_version (page_id, workspace_id, number, title, content) VALUES ('${page}', '${workspace}', 1, 'Measured page', '${text}');

INSERT INTO app.base (id, workspace_id, name) VALUES ('${base}', '${workspace}', 'Measured base');
${member(base, "base")}
INSERT INTO app.base_table (id, workspace_id, base_id, name, position) VALUES ('${table}', '${workspace}', '${base}', 'Items', 1);
INSERT INTO app.base_field (id, workspace_id, base_id, table_id, name, type, position)
  VALUES ('${field}', '${workspace}', '${base}', '${table}', 'Name', 'text', 1);
INSERT INTO app.base_entry (id, workspace_id, base_id, table_id, doc, position)
  SELECT gen_random_uuid(), '${workspace}', '${base}', '${table}', jsonb_build_object('${field}', 'Item ' || lpad(n::text, 2, '0')), n
    FROM generate_series(1, ${ROWS}) n;

INSERT INTO app.teamspace (id, workspace_id, name) VALUES ('${teamspace}', '${workspace}', 'Measured teamspace');
${member(teamspace, "teamspace")}
INSERT INTO app.page (id, workspace_id, place_id, position, title, created_by) VALUES
  ${numbers.map((n) => `('${id("click team page", Number(n))}', '${workspace}', '${teamspace}', ${Number(n)}, 'Team page ${n}', '${user}')`).join(",")};
INSERT INTO app.page_version (page_id, workspace_id, number, title)
  SELECT id, workspace_id, 1, title FROM app.page WHERE place_id = '${teamspace}';

INSERT INTO app.board (workspace_id, place_id, name) VALUES ('${workspace}', '${project}', 'Measured board');

INSERT INTO app.file (id, workspace_id, project_id, name, created_by)
  SELECT overlay(overlay(md5('click file' || n) placing '4' from 13) placing '8' from 17)::uuid, '${workspace}', '${project}', 'measured-' || lpad(n::text, 2, '0') || '.txt', '${user}'
    FROM generate_series(1, ${ROWS}) n;
INSERT INTO app.file_version (file_id, workspace_id, number, name, content_type, size, sha256, storage_key,
                              created_by, scan_state, scanned_at)
  SELECT id, workspace_id, 1, name, 'text/plain', 1, repeat('0', 64), 'click/' || id, '${user}', 'clean', now()
    FROM app.file WHERE name LIKE 'measured-%' AND workspace_id = '${workspace}';

SELECT app.write_chat_message(gen_random_uuid(), c.id, 'Message ' || lpad(n::text, 2, '0'))
  FROM app.chat_channel c, generate_series(1, ${ROWS}) n
 WHERE c.workspace_id = '${workspace}' AND c.is_general;
COMMIT;`);
  return ids;
}

function flows(ids: ReturnType<typeof seed>): Flow[] {
  const root = `/workspaces/${ids.workspace}`;
  const project = `${root}/projekte/${ids.project}`;
  const uuid = "[0-9a-f-]{36}";
  const link = (path: string) => `a[href="${path}"], a[href^="${path}?"]`;
  const area = (
    name: string,
    path: string,
    done: Omit<Done, "path">,
  ): Flow => ({
    name,
    start: project,
    link: link(path),
    done: { path, ...done },
  });
  const openSearch = async (page: Page) => {
    await clickable(page, link("/suche"));
    await page
      .locator(link("/suche"))
      .filter({ visible: true })
      .first()
      .click();
    const input = page.getByRole("combobox", { name: "Alles durchsuchen" });
    await input.fill("Task");
    await page.getByRole("dialog").getByRole("option").first().waitFor();
  };
  /** The same once more, after another page. */
  const again = (flow: Flow): Flow => ({
    ...flow,
    name: `${flow.name} again`,
    prepare: async (page) => {
      for (const [selector, path] of [
        [flow.link, flow.done.path!],
        [link(flow.start), flow.start],
      ] as const) {
        await (await clickable(page, selector)).click();
        await page.waitForURL((url) => url.pathname === path);
        await page.waitForTimeout(SETTLED_MS);
      }
    },
  });
  const openProject: Flow = {
    name: "Project",
    start: `${root}/projekte`,
    link: link(project),
    done: {
      path: project,
      selector: "a[href]",
      href: `^${project}/aufgaben/${uuid}`,
    },
  };
  const openTask: Flow = {
    name: "Task",
    start: project,
    link: `main a[href^="${project}/aufgaben/"]:not([href$="/neu"])`,
    done: { scope: "dialog[open]", heading: true },
  };
  const openPage: Flow = {
    name: "Wiki page",
    start: `${project}/dokumentation`,
    link: link(`${project}/dokumentation/${ids.page}`),
    done: {
      path: `${project}/dokumentation/${ids.page}`,
      text: `Paragraph ${ROWS}`,
    },
  };
  return [
    area("Project overview", `${root}/projekte`, {
      selector: "a[href]",
      href: `^${root}/projekte/${uuid}$`,
    }),
    openProject,
    again(openProject),
    openTask,
    {
      ...openTask,
      name: "Task again",
      prepare: async (page) => {
        await (await clickable(page, openTask.link)).click();
        const close = page.locator("dialog[open] [data-edge-back]");
        await close.waitFor();
        await page.waitForTimeout(SETTLED_MS);
        await close.click();
        await close.waitFor({ state: "detached" });
      },
    },
    openPage,
    again(openPage),
    {
      name: "Base",
      start: `${root}/bases`,
      link: link(`${root}/bases/${ids.base}`),
      done: { path: `${root}/bases/${ids.base}*`, text: `Item ${ROWS}` },
    },
    {
      name: "My tasks",
      start: `${root}/projekte`,
      link: link(`${root}/aufgaben`),
      done: {
        path: `${root}/aufgaben`,
        selector: "a[href]",
        href: `/aufgaben/${uuid}`,
      },
    },
    {
      name: "Chat",
      start: `${root}/projekte`,
      link: link(`${root}/chat`),
      done: {
        path: `${root}/chat*`,
        scope: "[role=log]",
        text: `Message ${ROWS}`,
      },
    },
    {
      name: "Quick search",
      start: project,
      link: link("/suche"),
      done: { scope: "dialog[open]", selector: "[role=option]" },
    },
    {
      name: "Search page",
      start: project,
      link: 'dialog[open] a[href^="/suche?"]',
      prepare: openSearch,
      done: { path: "/suche", selector: "[data-hit]" },
    },
    {
      name: "Teamspace",
      start: `${root}/wissen`,
      link: link(`${root}/wissen/${ids.teamspace}`),
      done: {
        path: `${root}/wissen/${ids.teamspace}`,
        text: `Team page ${ROWS}`,
      },
    },
    area("Boards", `${root}/boards`, { text: "Measured board" }),
    area("Files", `${root}/dateien`, { text: `measured-${ROWS}.txt` }),
  ];
}

// ---------------------------------------------------------------------------------------------------- probe

/** Runs in the page: times the next click to the first and to the complete painted answer. */
function arm({ done, limit }: { done: Done; limit: number }) {
  // The form of a page that is still loading lies over the page that is left, see src/app/_ui/page-loading/.
  const LOADING =
    '[aria-busy="true"], [role="progressbar"], [data-loading-spot]:not(:empty), [data-bone]';
  const OVERLAY = `[role="dialog"], [role="alertdialog"], dialog[open], ${LOADING}`;
  let start: number | undefined;
  let clicked = "";
  let changed = false;

  const visible = (element: Element) =>
    element.checkVisibility({
      opacityProperty: true,
      visibilityProperty: true,
    }) &&
    element.getClientRects().length > 0 &&
    !element.closest(".sr-only, [role=tooltip]");
  const appears = (node: Node) =>
    node instanceof Element &&
    [node, ...node.querySelectorAll(`${OVERLAY}, main`)].some(
      (one) => one.matches(`${OVERLAY}, main`) && visible(one),
    );
  const changes = (record: MutationRecord) => {
    const target =
      record.target instanceof Element
        ? record.target
        : record.target.parentElement;
    if (!target) return false;
    const added = [...record.addedNodes];
    if (added.some(appears)) return true;
    if (record.type === "attributes" && target.matches(OVERLAY)) {
      return visible(target);
    }
    if (!target.closest("main") || !visible(target)) return false;
    return (
      record.type !== "childList" ||
      [...added, ...record.removedNodes].some(
        (node) =>
          node instanceof Element ||
          (node instanceof Text && node.data.trim() !== ""),
      )
    );
  };

  const isLoading = () =>
    document.querySelector("[data-loading-spot]:not(:empty)") !== null;
  const isDone = () => {
    // How the page was left counts as its content, before its address is there.
    const kept = document.querySelector("[data-kept-page]");
    if (isLoading() && !kept) return false;
    const { pathname } = location;
    if (kept) {
      // Found below by what it holds.
    } else if (done.path?.endsWith("*")) {
      if (!pathname.startsWith(done.path.slice(0, -1))) return false;
    } else if (done.path && pathname !== done.path) return false;
    const scopes = [
      ...(kept ?? document).querySelectorAll(done.scope ?? "main"),
    ].filter(visible);
    return scopes.some((scope) => {
      if ([...scope.querySelectorAll(LOADING)].some(visible)) return false;
      if (done.heading) {
        return [...scope.querySelectorAll("h1, h2, h3, [role=heading]")].some(
          (heading) => {
            const title = heading.textContent!.trim();
            return title !== "" && clicked.includes(title) && visible(heading);
          },
        );
      }
      if (done.text) return scope.textContent!.includes(done.text);
      const pattern = done.href ? new RegExp(done.href) : undefined;
      return [...scope.querySelectorAll(done.selector!)].some(
        (element) =>
          visible(element) &&
          (!pattern || pattern.test(element.getAttribute("href") ?? "")),
      );
    });
  };

  const result = new Promise<{ reaction?: number; content?: number }>(
    (resolve) => {
      const times: { reaction?: number; content?: number } = {};
      const observer = new MutationObserver((records) => {
        if (start !== undefined && !changed) changed = records.some(changes);
      });
      // After the frame of this callback is painted.
      const painted = (then: (ms: number) => void) => {
        const channel = new MessageChannel();
        channel.port1.onmessage = () => then(performance.now() - start!);
        channel.port2.postMessage(null);
      };
      let reacting = false;
      let completing = false;
      const finish = () => {
        observer.disconnect();
        resolve(times);
      };
      const frame = () => {
        if (start !== undefined) {
          if (performance.now() - start > limit) return finish();
          // Its parts may fade in, so they do not count as visible when they are added.
          changed ||= isLoading();
          const complete = !completing && isDone();
          if (!reacting && (changed || complete)) {
            reacting = true;
            painted((ms) => (times.reaction = ms));
          }
          if (complete) {
            completing = true;
            painted((ms) => {
              times.content = ms;
              finish();
            });
          }
        }
        if (!completing) requestAnimationFrame(frame);
      };
      // The page must answer even if the click never arrives.
      setTimeout(finish, limit + 5_000);
      observer.observe(document.documentElement, {
        subtree: true,
        childList: true,
        characterData: true,
        attributes: true,
        attributeFilter: [
          "class",
          "style",
          "hidden",
          "open",
          "aria-busy",
          "aria-hidden",
        ],
      });
      window.addEventListener(
        "click",
        (event) => {
          start = event.timeStamp;
          clicked =
            (event.target as Element).closest("a")?.textContent?.trim() ?? "";
        },
        { capture: true, once: true },
      );
      requestAnimationFrame(frame);
    },
  );
  (window as unknown as { clickTimes: typeof result }).clickTimes = result;
}

// ---------------------------------------------------------------------------------------------------- run

/** Waits until React has taken over the link: before that a click loads the page anew. */
async function clickable(page: Page, selector: string) {
  const link = page.locator(selector).filter({ visible: true }).first();
  await link.waitFor({ timeout: LIMIT_MS });
  const element = (await link.elementHandle())!;
  await page.waitForFunction(
    (node) => Object.keys(node).some((key) => key.startsWith("__reactProps")),
    element,
    { timeout: LIMIT_MS },
  );
  return link;
}

/** Until nothing is asked for half a second, so that what is loaded ahead does not overlap the click. */
function watch(page: Page) {
  const pending = new Set<unknown>();
  let last = Date.now();
  page.on("request", (request) => {
    last = Date.now();
    if (request.resourceType() !== "eventsource") pending.add(request);
  });
  const ended = (request: unknown) => {
    last = Date.now();
    pending.delete(request);
  };
  page.on("requestfinished", ended);
  page.on("requestfailed", ended);
  return async () => {
    const from = Date.now();
    while (pending.size > 0 || Date.now() - last < 500) {
      // A request that never ends must not stop the measurement.
      if (Date.now() - from > 15_000) return pending.clear();
      await page.waitForTimeout(100);
    }
  };
}

async function click(
  context: BrowserContext,
  flow: Flow,
  delay: number,
): Promise<Timing> {
  // A new page each time: otherwise the router answers a repeated click from what it kept.
  const page = await context.newPage();
  try {
    const quiet = watch(page);
    await page.goto(flow.start, { timeout: LIMIT_MS });
    await flow.prepare?.(page);
    const link = await clickable(page, flow.link);
    await quiet();
    if (delay > 0) {
      // The latency that Chromium emulates is only a minimum: a slower answer would come without any.
      await page.route(
        (url) => !url.pathname.startsWith("/_next/static/"),
        async (route) => {
          await new Promise((done) => setTimeout(done, delay));
          // The router gives up what it no longer needs.
          await route.continue().catch(() => {});
        },
      );
    }
    await page.evaluate(arm, { done: flow.done, limit: LIMIT_MS });
    await link.click();
    const { reaction, content } = await page.evaluate(
      () =>
        (
          window as unknown as {
            clickTimes: Promise<{ reaction?: number; content?: number }>;
          }
        ).clickTimes,
    );
    if (content === undefined || reaction === undefined) {
      throw new Error(
        `no complete content after ${LIMIT_MS} ms (first reaction: ${reaction ?? "none"})`,
      );
    }
    return { reaction, content };
  } catch (error) {
    // The data is synthetic, so the log may show what the page held.
    const held = await page
      .locator("main")
      .first()
      .innerText({ timeout: 2_000 })
      .catch(() => "no main area");
    const links = await page
      .locator(flow.link)
      .count()
      .catch(() => -1);
    console.log(
      `  at ${page.url()}, ${links} matching link(s), main: ${held.replace(/\s+/g, " ").slice(0, 400)}`,
    );
    throw error;
  } finally {
    await page.close();
  }
}

async function measure(build: string, size: Size) {
  const ids = seed(size);
  const baseUrl = process.env.PUBLIC_URL!;
  const secret = docker([
    "compose",
    "exec",
    "-T",
    "app",
    "printenv",
    "BETTER_AUTH_SECRET",
  ]);
  const token = randomBytes(24).toString("hex");
  database(
    `INSERT INTO app.auth_session (id, expires_at, token, updated_at, user_id) VALUES (gen_random_uuid(), now() + interval '1 day', '${token}', now(), '${ids.user}');`,
  );
  const signature = createHmac("sha256", secret).update(token).digest("base64");

  const browser = await chromium.launch();
  const context = await browser.newContext({
    baseURL: baseUrl,
    viewport: { width: 1280, height: 720 },
  });
  await context.addCookies([
    {
      name: "qatlas-one.session_token",
      value: encodeURIComponent(`${token}.${signature}`),
      url: baseUrl,
    },
  ]);

  let measured = 0;
  for (const delay of DELAYS) {
    for (const flow of flows(ids)) {
      const samples: Timing[] = [];
      const began = Date.now();
      let failed = 0;
      for (let run = 0; run < WARMUPS + REPEATS && failed < 2; run++) {
        try {
          const timing = await click(context, flow, delay);
          failed = 0;
          if (run >= WARMUPS) samples.push(timing);
        } catch (error) {
          failed++;
          console.log(
            `  ${flow.name}, ${delay} ms, run ${run}: ${(error as Error).message.split("\n").slice(0, 3).join(" ")}`,
          );
        }
      }
      // Too few samples say nothing about a percentile.
      const kept = samples.length * 2 >= REPEATS ? samples : [];
      if (kept.length > 0) measured++;
      const result: Result = {
        build,
        size,
        delay,
        flow: flow.name,
        samples: kept,
      };
      appendFileSync(
        process.env.CLICK_TIMES_RESULTS!,
        `${JSON.stringify(result)}\n`,
      );
      console.log(
        `${build} ${size} ${delay} ms ${flow.name}: ${kept.length ? `reaction ${median(kept, "reaction")}, content ${median(kept, "content")}` : "not measured"} (${Math.round((Date.now() - began) / 1000)} s)`,
      );
    }
  }
  await browser.close();
  if (measured === 0) throw new Error("No flow could be measured");
}

// ---------------------------------------------------------------------------------------------------- report

/** Nearest rank. */
function percentile(samples: Timing[], key: keyof Timing, share: number) {
  const sorted = samples.map((it) => it[key]).toSorted((a, b) => a - b);
  return Math.round(sorted[Math.ceil(sorted.length * share) - 1]!);
}
const median = (samples: Timing[], key: keyof Timing) =>
  percentile(samples, key, 0.5);

function report() {
  const results: Result[] = readFileSync(
    process.env.CLICK_TIMES_RESULTS!,
    "utf8",
  )
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line) as Result);
  const builds = [...new Set(results.map((it) => it.build))].toSorted();
  const cell = (result: Result | undefined, key: keyof Timing) => {
    if (!result?.samples.length) return "not measured";
    return [0.5, 0.9]
      .map((share) => {
        const ms = percentile(result.samples, key, share);
        return ms > TARGETS[key] ? `**${ms} !**` : `${ms}`;
      })
      .join(" / ");
  };
  const columns = (["reaction", "content"] as const).flatMap((key) =>
    builds.map((build) => ({ key, build })),
  );
  const rows = new Map(
    results.map((it) => [`${it.size}|${it.delay}|${it.flow}`, it]),
  );
  const order = [...rows.values()].toSorted(
    (a, b) => Number(a.size === "large") - Number(b.size === "large"),
  );
  const table = [
    `Click to painted answer in ms, median / p90 of up to ${REPEATS} clicks. "!" marks a value over the target: reaction ${TARGETS.reaction} ms, content ${TARGETS.content} ms.`,
    ...builds.map(
      (build) =>
        `Build ${build}: ${process.env[`CLICK_TIMES_BUILD_${build.toUpperCase()}`] ?? ""}`,
    ),
    "",
    `| Flow | Data | Delay | ${columns.map(({ key, build }) => `${key} ${build}`).join(" | ")} |`,
    `| --- | --- | ---: | ${columns.map(() => "---:").join(" | ")} |`,
    ...order.map(
      ({ flow, size, delay }) =>
        `| ${flow} | ${size} | ${delay} | ${columns
          .map(({ key, build }) =>
            cell(
              results.find(
                (it) =>
                  it.build === build &&
                  it.size === size &&
                  it.delay === delay &&
                  it.flow === flow,
              ),
              key,
            ),
          )
          .join(" | ")} |`,
    ),
  ].join("\n");
  console.log(table);
  if (process.env.GITHUB_STEP_SUMMARY) {
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${table}\n\n`);
  }
}

const [first, size] = process.argv.slice(2);
if (first === "report") report();
else if (first && (size === "few" || size === "large")) {
  await measure(first, size);
} else {
  throw new Error("Expected report, or a build and few or large");
}
