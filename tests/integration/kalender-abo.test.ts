import { createHash, createHmac, randomBytes, randomUUID } from "node:crypto";
import ICAL from "ical.js";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { Actor } from "@/lib/auth/actor";
import {
  disableCalendarFeed,
  enableCalendarFeed,
  getCalendarFeed,
  renewCalendarFeed,
  saveCalendarFeedSelection,
} from "@/lib/calendars/feed";
import { createApiTokenValue } from "@/lib/tokens/token";
import { baseUrl, compose, psql, psqlSession } from "./stack";

// The calendar of a subscription: managed through the operations as buketz_app, fetched over HTTP from the app.
vi.mock("@/lib/db", async () => import("./psql-db"));

const run = randomBytes(4).toString("hex");
const names = ["anna", "owner"] as const;
type Name = (typeof names)[number];
const ids = Object.fromEntries(names.map((n) => [n, randomUUID()])) as Record<
  Name,
  string
>;
const cookies = {} as Record<Name, string>;
const actor = (name: Name): Actor => ({ accountId: ids[name] });
const token = createApiTokenValue();
const ws = randomUUID();
const project = {
  shown: randomUUID(),
  archived: randomUUID(),
  // Only the owner is in it.
  foreign: randomUUID(),
};
type Project = keyof typeof project;
const taskId = {
  due: randomUUID(),
  planned: randomUUID(),
  done: randomUUID(),
  trashed: randomUUID(),
  archived: randomUUID(),
  foreign: randomUUID(),
  watched: randomUUID(),
  far: randomUUID(),
};
type Task = keyof typeof taskId;
const sql = (text: string) => psql("postgres", text);
const admin = (text: string) =>
  expect(psqlSession("postgres", text)).not.toContain("ERROR");
/** An address of TEST-NET-3 of its own, apart from the budget of other files. */
const client = "203.0.113.77";

async function fetchFeed(
  address: string,
  headers: Record<string, string> = {},
) {
  const response = await fetch(address, {
    headers: { "X-Forwarded-For": client, ...headers },
    redirect: "manual",
  });
  return { response, body: await response.text() };
}

async function events(address: string) {
  const { response, body } = await fetchFeed(address);
  expect(response.status).toBe(200);
  return new ICAL.Component(ICAL.parse(body))
    .getAllSubcomponents("vevent")
    .map((component) => new ICAL.Event(component));
}
const summaries = async (address: string) =>
  (await events(address)).map((event) => event.summary).sort();

async function address(name: Name = "anna") {
  return (await getCalendarFeed(actor(name))).feed!.address!;
}
const tokenIn = (url: string) => /\/kalender\/(.+)\.ics$/.exec(url)![1]!;
const hashOf = (value: string) =>
  createHash("sha256").update(value).digest("hex");

function addTask(name: Task, place: Project, set: string) {
  const id = taskId[name];
  return `BEGIN;
INSERT INTO app.task_project (task_id, project_id, workspace_id) VALUES ('${id}', '${project[place]}', '${ws}');
INSERT INTO app.task (id, workspace_id, title, status_id)
  SELECT '${id}', '${ws}', 'T-${name}', s.id FROM app.task_status s
   WHERE s.workspace_id = '${ws}' AND s.category = 'open' ORDER BY s.position LIMIT 1;
UPDATE app.task SET ${set} WHERE id = '${id}';
COMMIT;`;
}

beforeAll(() => {
  const secret = compose([
    "exec",
    "-T",
    "app",
    "printenv",
    "BETTER_AUTH_SECRET",
  ]).trim();
  // What the operations need to seal an address the app can open, and to write it.
  process.env.BETTER_AUTH_SECRET = secret;
  process.env.PUBLIC_URL = baseUrl;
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
  const mine = `assignee_id = '${ids.anna}'`;
  const soon = "deadline_date = current_date + 5";
  admin(`INSERT INTO app.auth_user (id, name, email, email_verified, two_factor_enabled) VALUES
  ${names.map((n) => `('${ids[n]}', '${n}', '${n}-abo-${run}@qatlas-one.test', true, ${n === "owner"})`).join(",")};
INSERT INTO app.auth_two_factor (id, secret, backup_codes, user_id, verified) VALUES
  ('${randomUUID()}', 'x', 'x', '${ids.owner}', true);
INSERT INTO app.auth_session (id, expires_at, token, updated_at, user_id) VALUES ${sessions.join(",")};
INSERT INTO app.api_token (user_id, name, token_hash, prefix) VALUES
  ('${ids.owner}', 'abo ${run}', '${token.hash}', '${token.displayPrefix}');
INSERT INTO app.workspace (id, name) VALUES ('${ws}', 'Abo ${run}');
INSERT INTO app.workspace_member (workspace_id, user_id, role_id) VALUES
  ('${ws}', '${ids.anna}', ${role("member")}), ('${ws}', '${ids.owner}', ${role("owner")});
INSERT INTO app.project (id, workspace_id, name) VALUES
  ${(Object.keys(project) as Project[]).map((key) => `('${project[key]}', '${ws}', 'P-${key}')`).join(",")};
INSERT INTO app.project_member (project_id, workspace_id, user_id, role_id) VALUES
  ('${project.shown}', '${ws}', '${ids.anna}', ${role("project_editor")}),
  ('${project.archived}', '${ws}', '${ids.anna}', ${role("project_editor")}),
  ('${project.foreign}', '${ws}', '${ids.owner}', ${role("project_editor")});
${addTask("due", "shown", `${mine}, ${soon}`)}
${addTask("planned", "shown", `${mine}, planned_at = now() + interval '3 days', planned_time_zone = 'Europe/Berlin'`)}
${addTask("done", "shown", `${mine}, ${soon}, status_id = (SELECT id FROM app.task_status WHERE workspace_id = '${ws}' AND is_default_done)`)}
${addTask("trashed", "shown", `${mine}, ${soon}, deleted_at = now()`)}
${addTask("archived", "archived", `${mine}, ${soon}`)}
${addTask("foreign", "foreign", soon)}
${addTask("watched", "shown", soon)}
${addTask("far", "shown", `${mine}, deadline_date = current_date + 800`)}
UPDATE app.project SET archived_at = now() WHERE id = '${project.archived}';
INSERT INTO app.watch (account_id, task_id, state) VALUES
  ('${ids.anna}', '${taskId.watched}', 'watching'), ('${ids.anna}', '${taskId.foreign}', 'watching');`);
});

afterAll(() => {
  const accounts = names.map((n) => `'${ids[n]}'`).join(",");
  admin(`DELETE FROM app.workspace WHERE id = '${ws}';
DELETE FROM app.auth_user WHERE id IN (${accounts});
DELETE FROM app.rate_limit_counter WHERE key LIKE '%${client}%';`);
});

describe("the calendar of a subscription", () => {
  const BOTH = ["Deadline: T-due", "T-planned"];

  it("shows the own open tasks that the account sees now, and no others", async () => {
    await enableCalendarFeed(actor("anna"));
    const url = await address();
    expect(await summaries(url)).toEqual(BOTH);
    await enableCalendarFeed(actor("anna"));
    expect(await address()).toBe(url);

    await saveCalendarFeedSelection(actor("anna"), {
      workspaceIds: [ws],
      includeWatched: true,
    });
    expect(await summaries(url)).toEqual(
      [...BOTH, "Deadline: T-watched"].sort(),
    );
    await saveCalendarFeedSelection(actor("anna"), {
      workspaceIds: [],
      includeWatched: false,
    });
    expect(await summaries(url)).toEqual([]);
    await saveCalendarFeedSelection(actor("anna"), {
      workspaceIds: [ws],
      includeWatched: false,
    });
  });

  it("answers a conditional request with 304 until something changes", async () => {
    const url = await address();
    const { response } = await fetchFeed(url);
    const etag = response.headers.get("etag")!;
    expect(response.headers.get("cache-control")).toBe("private, no-cache");
    expect(response.headers.get("referrer-policy")).toBe("no-referrer");
    expect(response.headers.get("x-robots-tag")).toBe("noindex, nofollow");
    expect(
      (await fetchFeed(url, { "If-None-Match": etag })).response.status,
    ).toBe(304);
    admin(
      `UPDATE app.task SET deadline_date = current_date + 9 WHERE id = '${taskId.due}'`,
    );
    expect(
      (await fetchFeed(url, { "If-None-Match": etag })).response.status,
    ).toBe(200);
  });

  it("has a moved deadline once, on its new day", async () => {
    const found = (await events(await address())).filter((event) =>
      event.uid.startsWith(taskId.due),
    );
    expect(found).toHaveLength(1);
    expect(found[0]!.startDate.toString()).toBe(
      sql("SELECT to_char(current_date + 9, 'YYYY-MM-DD')"),
    );
  });

  it("says nothing of a task where the workspace shows no titles", async () => {
    const path = `${baseUrl}/api/v1/workspaces/${ws}/calendar-titles`;
    const call = (init: RequestInit) =>
      fetch(path, {
        ...init,
        headers: {
          "Content-Type": "application/json",
          Origin: baseUrl,
          "Idempotency-Key": randomUUID(),
          "X-Forwarded-For": client,
          ...(init.headers as Record<string, string>),
        },
      });
    const read = await call({ headers: { Cookie: cookies.owner } });
    expect(read.status).toBe(200);
    const { version } = (await read.json()) as { version: number };
    const off = JSON.stringify({ shown: false, version });
    const others: Record<string, string>[] = [
      { Cookie: cookies.anna },
      { Authorization: `Bearer ${token.token}` },
    ];
    for (const headers of others) {
      const refused = await call({ method: "PATCH", body: off, headers });
      expect(refused.status).toBe(403);
    }
    const done = await call({
      method: "PATCH",
      body: off,
      headers: { Cookie: cookies.owner },
    });
    expect(done.status).toBe(200);

    const { body } = await fetchFeed(await address());
    expect(body).not.toContain("T-due");
    expect(body).not.toContain("P-shown");
    expect(await summaries(await address())).toEqual([
      "Aufgabe fällig",
      "Aufgabe fällig",
    ]);
    expect(
      sql(
        `SELECT count(*) FROM app.audit_item WHERE workspace_id = '${ws}' AND after ->> 'calendarTitles' = 'false'`,
      ),
    ).toBe("1");
    admin(
      `UPDATE app.workspace_setting SET calendar_titles = true WHERE workspace_id = '${ws}'`,
    );
  });

  it("is managed only in person and by the person itself", async () => {
    const withToken: Actor = {
      accountId: ids.owner,
      tokenId: sql(
        `SELECT id FROM app.api_token WHERE token_hash = '${token.hash}'`,
      ),
    };
    expect(() => getCalendarFeed(withToken)).toThrow();
    // Also the database refuses a token and another account.
    const seen = (settings: string) =>
      psqlSession(
        "buketz_app",
        `BEGIN; ${settings} SELECT count(*) FROM app.calendar_feed; ROLLBACK;`,
      );
    const as = (account: string, extra = "") =>
      `SELECT set_config('buketz.acting_account', '${account}', true)${extra};`;
    expect(seen(as(ids.anna))).toMatch(/^1$/m);
    expect(seen(as(ids.owner))).toMatch(/^0$/m);
    expect(
      seen(
        as(
          ids.anna,
          `, set_config('buketz.acting_token', '${withToken.tokenId}', true)`,
        ),
      ),
    ).toMatch(/^0$/m);
  });

  it("answers a wrong, renewed, switched off or locked address the same", async () => {
    const old = await address();
    await renewCalendarFeed(actor("anna"));
    const url = await address();
    expect(url).not.toBe(old);
    expect((await events(url)).length).toBeGreaterThan(0);

    const missing = async (target: string) => {
      const { response, body } = await fetchFeed(target);
      const headers = Object.fromEntries(response.headers);
      delete headers.date;
      return { status: response.status, body, headers };
    };
    const wrong = await missing(`${baseUrl}/kalender/${"a".repeat(43)}.ics`);
    expect(wrong.status).toBe(404);
    expect(await missing(`${baseUrl}/kalender/short.ics`)).toEqual(wrong);
    expect(await missing(old)).toEqual(wrong);

    admin(
      `UPDATE app.auth_user SET locked_at = now() WHERE id = '${ids.anna}'`,
    );
    expect(await missing(url)).toEqual(wrong);
    admin(`UPDATE app.auth_user SET locked_at = NULL WHERE id = '${ids.anna}'`);
    await disableCalendarFeed(actor("anna"));
    expect(await missing(url)).toEqual(wrong);
  });

  it("ends what the account lost at the next request", async () => {
    await enableCalendarFeed(actor("anna"));
    const url = await address();
    admin(
      `DELETE FROM app.project_member WHERE project_id = '${project.shown}' AND user_id = '${ids.anna}'`,
    );
    expect(await summaries(url)).toEqual([]);
  });

  it("takes 60 requests in an hour", async () => {
    const url = await address();
    const key = `calendar-feed:${hashOf(tokenIn(url))}`;
    admin(
      `INSERT INTO app.rate_limit_counter (key, available, updated_at) VALUES ('${key}', 0, clock_timestamp() + interval '1 hour')
       ON CONFLICT (key) DO UPDATE SET available = excluded.available, updated_at = excluded.updated_at`,
    );
    const { response } = await fetchFeed(url);
    expect(response.status).toBe(429);
    expect(Number(response.headers.get("retry-after"))).toBeGreaterThan(0);
  });

  it("is in no log, and no database row holds the address", async () => {
    const value = tokenIn(await address());
    expect(compose(["logs", "--no-color", "app", "worker"])).not.toContain(
      value,
    );
    expect(
      sql(
        `SELECT count(*) FROM app.calendar_feed f WHERE f::text LIKE '%${value}%'`,
      ),
    ).toBe("0");
  });

  it("is gone with a deleted account", () => {
    admin(
      `UPDATE app.auth_user SET locked_at = now(), deleted_at = now() WHERE id = '${ids.anna}'`,
    );
    expect(
      sql(
        `SELECT count(*) FROM app.calendar_feed WHERE account_id = '${ids.anna}'`,
      ),
    ).toBe("0");
  });
});
