import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { addDays, addMonths } from "@/lib/tasks/calendar-days";
import { createApiTokenValue } from "@/lib/tokens/token";
import { baseUrl, compose, psql, psqlSession, waitFor } from "./stack";

// Calendars of others over the API, fetched by the worker from the web server of compose.ci.yaml. Every address holds a
// value of this run that stands for a secret.
const run = randomBytes(4).toString("hex");
const secret = `geheim-${randomBytes(12).toString("hex")}`;
const siteUrl = `http://127.0.0.1:${process.env.CI_SITE_PORT ?? "8091"}`;
const address = (path = "/kalender.ics") =>
  `https://linkvorschau-site${path}?key=${secret}`;

const names = ["anna", "bert", "carl", "owner", "admin"] as const;
type Name = (typeof names)[number];
const ids = Object.fromEntries(names.map((n) => [n, randomUUID()])) as Record<
  Name,
  string
>;
const cookies = {} as Record<Name, string>;
const tokens = { anna: createApiTokenValue(), owner: createApiTokenValue() };
const ws = randomUUID();
/** An address of TEST-NET-3 of its own, apart from the budget of other files. */
const client = "203.0.113.78";
const sql = (text: string) => psql("postgres", text);
const admin = (text: string) =>
  expect(psqlSession("postgres", text)).not.toContain("ERROR");

type Calendar = {
  id: string;
  name: string;
  host: string | null;
  shown: boolean;
  syncing: boolean;
  syncedAt: string | null;
  error: string | null;
  paused: boolean;
};
type Dates = {
  calendars: { id: string; state: string; incomplete: boolean }[];
  dates: {
    calendarId: string;
    title: string | null;
    url: string | null;
    day: string;
    lastDay: string;
    startAt: string | null;
  }[];
};

const call = (
  who: Name | Record<string, string>,
  method: string,
  path: string,
  body?: object,
) =>
  fetch(`${baseUrl}/api/v1/me/${path}`, {
    method,
    headers: {
      ...(typeof who === "string" ? { Cookie: cookies[who] } : who),
      "Content-Type": "application/json",
      "X-Forwarded-For": client,
      Origin: baseUrl,
      "Idempotency-Key": randomUUID(),
    },
    ...(body && { body: JSON.stringify(body) }),
  });
async function ok<T>(response: Promise<Response>, status = 200): Promise<T> {
  const answer = await response;
  const text = await answer.text();
  expect(answer.status, text).toBe(status);
  expect(text).not.toContain(secret);
  return JSON.parse(text) as T;
}

const list = async (who: Name) =>
  (await ok<{ data: Calendar[] }>(call(who, "GET", "calendars"))).data;
const add = (who: Name, to = address(), name = "Verein") =>
  ok<Calendar>(
    call(who, "POST", "calendars", { name, address: to, color: "blue" }),
    201,
  );
const one = async (who: Name, id: string) =>
  (await list(who)).find((it) => it.id === id)!;
/** Once the fetch that the person waits for is over. */
const settled = (who: Name, id: string) =>
  waitFor(
    () => one(who, id),
    (it) => !it.syncing,
    90_000,
    500,
  );
async function added(who: Name, to?: string, name?: string) {
  const { id } = await add(who, to, name);
  return settled(who, id);
}

const today = new Date().toISOString().slice(0, 10);
const soon = { from: today, to: addDays(today, 10) };
const dates = (who: Name, { from, to } = soon) =>
  ok<Dates>(call(who, "GET", `calendar-dates?from=${from}&to=${to}`));

const put = async (path: string, body: string, status = 200) => {
  await fetch(`${siteUrl}/_put?path=${path}&status=${status}`, {
    method: "POST",
    body,
  });
};
const compact = (day: string) => day.replaceAll("-", "");
const TITLE = `Vorstand-${run}`;
const calendar = (title = TITLE) =>
  [
    "BEGIN:VCALENDAR",
    "BEGIN:VEVENT",
    `UID:holiday-${run}`,
    "SUMMARY:Feiertag",
    `DTSTART;VALUE=DATE:${compact(addDays(today, 2))}`,
    "END:VEVENT",
    "BEGIN:VEVENT",
    `UID:series-${run}`,
    `SUMMARY:${title}`,
    "URL:https://example.org/verein",
    `DTSTART;TZID=W. Europe Standard Time:${compact(addDays(today, 3))}T193000`,
    `DTEND;TZID=W. Europe Standard Time:${compact(addDays(today, 3))}T210000`,
    "RRULE:FREQ=WEEKLY",
    "END:VEVENT",
    "END:VCALENDAR",
    "",
  ].join("\r\n");

type Seen = { path: string; headers: Record<string, string> };
const fetches = async (path = "/kalender.ics") =>
  ((await (await fetch(`${siteUrl}/_log`)).json()) as Seen[]).filter(
    (it) => it.path === `${path}?key=${secret}`,
  );

const sourceOf = (id: string) =>
  sql(`SELECT source_id FROM app.other_calendar WHERE id = '${id}'`);
/** What the round of every minute does for a calendar that is due. */
const round = (id: string, set = "") => {
  const source = sourceOf(id);
  admin(`UPDATE app.other_calendar SET next_sync_at = now()${set} WHERE source_id = '${source}';
INSERT INTO app.job (type, key, payload, max_attempts)
  VALUES ('calendars.sync', '${source}', '{"sourceId": "${source}"}', 5) ON CONFLICT DO NOTHING;`);
};

beforeAll(async () => {
  const key = compose([
    "exec",
    "-T",
    "app",
    "printenv",
    "BETTER_AUTH_SECRET",
  ]).trim();
  const sessions = names.map((n) => {
    const value = randomBytes(24).toString("hex");
    const signature = createHmac("sha256", key).update(value).digest("base64");
    cookies[n] =
      `qatlas-one.session_token=${encodeURIComponent(`${value}.${signature}`)}`;
    return `('${randomUUID()}', now() + interval '1 hour', '${value}', now(), '${ids[n]}')`;
  });
  const role = (it: string) =>
    `(SELECT id FROM app.role WHERE workspace_id IS NULL AND key = '${it}')`;
  admin(`INSERT INTO app.auth_user (id, name, email, email_verified, two_factor_enabled) VALUES
  ${names.map((n) => `('${ids[n]}', '${n}', '${n}-andere-${run}@qatlas-one.test', true, ${n === "owner"})`).join(",")};
INSERT INTO app.auth_two_factor (id, secret, backup_codes, user_id, verified) VALUES
  ('${randomUUID()}', 'x', 'x', '${ids.owner}', true);
INSERT INTO app.auth_session (id, expires_at, token, updated_at, user_id) VALUES ${sessions.join(",")};
INSERT INTO app.instance_admin (user_id) VALUES ('${ids.admin}');
INSERT INTO app.api_token (user_id, name, token_hash, prefix) VALUES
  ('${ids.anna}', 'andere ${run} a', '${tokens.anna.hash}', '${tokens.anna.displayPrefix}'),
  ('${ids.owner}', 'andere ${run} o', '${tokens.owner.hash}', '${tokens.owner.displayPrefix}');
INSERT INTO app.workspace (id, name) VALUES ('${ws}', 'Andere ${run}');
INSERT INTO app.workspace_member (workspace_id, user_id, role_id) VALUES
  ('${ws}', '${ids.anna}', ${role("member")}), ('${ws}', '${ids.bert}', ${role("member")}),
  ('${ws}', '${ids.owner}', ${role("owner")});`);
  await put("/kalender.ics", calendar());
});

afterAll(() => {
  const accounts = names.map((n) => `'${ids[n]}'`).join(",");
  admin(`DELETE FROM app.workspace WHERE id = '${ws}';
DELETE FROM app.auth_user WHERE id IN (${accounts});
DELETE FROM app.auth_rate_limit WHERE key LIKE ANY (ARRAY[${names.map((n) => `'${ids[n]}|%'`).join(",")}]);
DELETE FROM app.rate_limit_counter WHERE key LIKE '%${client}%';`);
});

let mine: Calendar;

describe("a calendar of others", () => {
  it("comes with the first fetch, on the right day and at the right time", async () => {
    const entered = await add("anna", address().replace("https:", "webcal:"));
    expect(entered).toMatchObject({
      host: "linkvorschau-site",
      syncing: true,
      syncedAt: null,
      error: null,
    });
    mine = await settled("anna", entered.id);
    expect(mine).toMatchObject({ error: null, paused: false });
    expect(mine.syncedAt).not.toBeNull();
    const shown = await dates("anna");
    expect(shown.calendars).toEqual([
      expect.objectContaining({
        id: mine.id,
        state: "ready",
        incomplete: false,
      }),
    ]);
    const evening = sql(
      `SELECT to_char(('${addDays(today, 3)} 19:30'::timestamp AT TIME ZONE 'Europe/Berlin') AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI')`,
    );
    expect(
      shown.dates.map(({ title, day, lastDay, startAt, url }) => ({
        title,
        day,
        lastDay,
        at: startAt?.slice(0, 16) ?? null,
        url,
      })),
    ).toEqual(
      [
        { title: "Feiertag", days: 2, at: null, url: null },
        {
          title: TITLE,
          days: 3,
          at: evening,
          url: "https://example.org/verein",
        },
        {
          title: TITLE,
          days: 10,
          at: expect.any(String),
          url: "https://example.org/verein",
        },
      ].map(({ days, ...rest }) => ({
        ...rest,
        day: addDays(today, days),
        lastDay: addDays(today, days),
      })),
    );
    // Nothing that names the instance or a person.
    const [seen] = await fetches();
    expect(seen!.headers["user-agent"]).not.toMatch(/qatlas-one/i);
    expect(seen!.headers).not.toHaveProperty("cookie");
  });

  it("works out a month that is far away once somebody looks at it", async () => {
    const month = addMonths(today.slice(0, 7), 30);
    const far = { from: `${month}-01`, to: `${month}-28` };
    expect(await dates("anna", far)).toMatchObject({
      calendars: [{ state: "calculating" }],
      dates: [],
    });
    const shown = await waitFor(
      () => dates("anna", far),
      ({ calendars }) => calendars[0]?.state === "ready",
      60_000,
      500,
    );
    expect(shown.dates).toHaveLength(4);
  });

  it("is switched off and on, renamed, and asked for days that are too many", async () => {
    const path = `calendars/${mine.id}`;
    const off = await ok<Calendar>(
      call("anna", "PATCH", path, { shown: false, name: "Chor" }),
    );
    expect(off).toMatchObject({ shown: false, name: "Chor" });
    expect(await dates("anna")).toMatchObject({ calendars: [], dates: [] });
    await ok(call("anna", "PATCH", path, { shown: true }));
    expect((await dates("anna")).dates).toHaveLength(3);
    for (const range of [
      `from=${today}&to=${addDays(today, 62)}`,
      `from=${today}&to=${addDays(today, -1)}`,
    ]) {
      const { status } = await call("anna", "GET", `calendar-dates?${range}`);
      expect(status, range).toBe(400);
    }
  });

  it.each([
    "http://linkvorschau-site/kalender.ics",
    "https://user:word@linkvorschau-site/kalender.ics",
    "https://linkvorschau-site:8443/kalender.ics",
    "file:///etc/passwd",
    "kalender",
  ])("is never fetched from %s", async (to) => {
    const refused = await call("anna", "POST", "calendars", {
      name: "x",
      address: `${to}?key=${secret}`,
      color: "blue",
    });
    expect(refused.status).toBe(400);
    const text = await refused.text();
    expect(text).toContain('"field":"address"');
    expect(text).not.toContain(secret);
  });
});

describe("whoever else there is", () => {
  it("sees nothing of it, neither as an owner nor as an instance admin", async () => {
    for (const who of ["bert", "owner", "admin"] as const) {
      expect(await list(who)).toEqual([]);
      expect(await dates(who)).toMatchObject({ calendars: [], dates: [] });
      for (const [method, path, body] of [
        ["PATCH", "", { name: "x" }],
        ["POST", "/sync", undefined],
        ["DELETE", "", undefined],
      ] as const) {
        const answer = await call(
          who,
          method,
          `calendars/${mine.id}${path}`,
          body,
        );
        expect(answer.status, `${who} ${method}`).toBe(404);
      }
    }
    expect(await list("anna")).toHaveLength(1);
  });

  it("is refused with a token, also with one of the person", async () => {
    for (const { token } of Object.values(tokens)) {
      for (const [method, path, body] of [
        ["GET", "calendars", undefined],
        [
          "POST",
          "calendars",
          { name: "x", address: address("/token"), color: "blue" },
        ],
        ["GET", `calendar-dates?from=${today}&to=${today}`, undefined],
        ["PATCH", `calendars/${mine.id}`, { name: "x" }],
        ["POST", `calendars/${mine.id}/sync`, undefined],
        ["DELETE", `calendars/${mine.id}`, undefined],
      ] as const) {
        const answer = await call(
          { Authorization: `Bearer ${token}` },
          method,
          path,
          body,
        );
        expect(answer.status, `${method} ${path}`).toBe(403);
        expect(await answer.text()).toContain("token_not_allowed");
      }
    }
  });

  it("gets no row from the database either", () => {
    const seen = (settings: string) =>
      psqlSession(
        "buketz_app",
        `BEGIN; ${settings}
SELECT (SELECT count(*) > 0 FROM app.other_calendar), (SELECT count(*) > 0 FROM app.calendar_source),
       (SELECT count(*) > 0 FROM app.calendar_source_month), (SELECT count(*) > 0 FROM app.other_calendar_month); ROLLBACK;`,
      )
        .split("\n")
        .at(-1);
    const as = (account: string, more = "") =>
      `SELECT set_config('buketz.acting_account', '${account}', true)${more};`;
    const token = sql(
      `SELECT id FROM app.api_token WHERE token_hash = '${tokens.anna.hash}'`,
    );
    const source = `, set_config('buketz.calendar_source', '${sourceOf(mine.id)}', true)`;
    expect(seen(as(ids.anna))).toBe("t|t|t|t");
    const nothing = "f|f|f|f";
    expect(seen("")).toBe(nothing);
    for (const who of ["bert", "owner", "admin"] as const) {
      expect(seen(as(ids[who])), who).toBe(nothing);
      // What the worker names opens nothing for an account.
      expect(seen(as(ids[who], source)), who).toBe(nothing);
    }
    expect(
      seen(
        as(
          ids.anna,
          `, set_config('buketz.acting_token', '${token}', true)${source}`,
        ),
      ),
    ).toBe(nothing);
  });

  it("finds its texts in no other table, and its address in none, nor in a log or job", async () => {
    const tablesWith = (text: string) =>
      sql(`SELECT string_agg(c.relname, ',' ORDER BY c.relname) FROM pg_class c
 WHERE c.relnamespace = 'app'::regnamespace AND c.relkind = 'r'
   AND (xpath('/row/n/text()', query_to_xml(format('SELECT count(*) AS n FROM app.%I x WHERE strpos(x::text, %L) > 0', c.relname, '${text}'), false, true, '')))[1]::text <> '0'`);
    // Neither the search nor the changes that others read nor the audit log.
    expect(tablesWith(TITLE)).toBe("calendar_source,calendar_source_month");
    expect(tablesWith(secret)).toBe("");
    const keys = sql(
      `SELECT string_agg(DISTINCT k, ',' ORDER BY k) FROM app.job j, jsonb_object_keys(j.payload) k WHERE j.type LIKE 'calendars.%'`,
    );
    expect(keys).toBe("calendarId,sourceId");
    const logs = compose(["logs", "--no-color", "app", "worker", "fetcher"]);
    expect(logs).not.toContain(secret);
  });
});

describe("two people with the same calendar", () => {
  let other: Calendar;

  /** Keeps the usual round away, which can come at any moment. */
  const rest = () =>
    admin(
      "UPDATE app.other_calendar SET next_sync_at = now() + interval '1 day' WHERE next_sync_at IS NOT NULL",
    );

  it("do not learn of each other", async () => {
    rest();
    const before = await one("anna", mine.id);
    const entered = await add("bert");
    // As with a calendar that nobody has.
    expect(entered).toMatchObject({ syncing: true, syncedAt: null });
    other = await settled("bert", entered.id);
    expect(other.error).toBeNull();
    expect((await dates("bert")).dates).toHaveLength(3);
    expect(sourceOf(other.id)).toBe(sourceOf(mine.id));
    // The one before sees no comparison that it has not asked for.
    expect((await one("anna", mine.id)).syncedAt).toBe(before.syncedAt);
    // What somebody else has looked at still has to be worked out.
    const month = addMonths(today.slice(0, 7), 30);
    const far = { from: `${month}-01`, to: `${month}-28` };
    expect((await dates("bert", far)).calendars[0]!.state).toBe("calculating");
  });

  it("share one fetch in every round", async () => {
    rest();
    const before = (await fetches()).length;
    const people = [
      ["anna", await one("anna", mine.id)],
      ["bert", await one("bert", other.id)],
    ] as const;
    round(mine.id);
    for (const [who, { id, syncedAt }] of people) {
      const now = await waitFor(
        () => one(who, id),
        (it) => it.syncedAt! > syncedAt!,
        60_000,
        500,
      );
      expect(now.syncedAt! > syncedAt!).toBe(true);
    }
    expect((await fetches()).length).toBe(before + 1);
  });

  it("keep it until the last one has removed it", async () => {
    const source = sourceOf(mine.id);
    const left = () =>
      sql(
        `SELECT (SELECT count(*) FROM app.calendar_source WHERE id = '${source}') + (SELECT count(*) FROM app.calendar_source_month WHERE source_id = '${source}')`,
      );
    expect((await call("bert", "DELETE", `calendars/${other.id}`)).status).toBe(
      204,
    );
    expect(left()).not.toBe("0");
    expect((await dates("anna")).dates).toHaveLength(3);
    expect(await list("bert")).toEqual([]);
  });
});

describe("a calendar that cannot be fetched", () => {
  const sync = (id: string) =>
    ok<Calendar>(call("anna", "POST", `calendars/${id}/sync`));

  it("keeps what it showed, rests after 30 days and starts again when asked", async () => {
    const before = await one("anna", mine.id);
    await put("/kalender.ics", "", 500);
    expect(await sync(mine.id)).toMatchObject({ syncing: true });
    expect(await settled("anna", mine.id)).toMatchObject({
      error: "http-error",
      syncedAt: before.syncedAt,
      paused: false,
    });
    expect((await dates("anna")).dates).toHaveLength(3);

    round(
      mine.id,
      ", requested_at = now(), failures = 40, failing_since = now() - interval '31 days'",
    );
    expect(await settled("anna", mine.id)).toMatchObject({ paused: true });
    expect(
      sql(
        `SELECT count(*) FROM app.other_calendar WHERE id = '${mine.id}' AND next_sync_at IS NULL`,
      ),
    ).toBe("1");

    await put("/kalender.ics", calendar("Neuer Titel"));
    expect(await sync(mine.id)).toMatchObject({ paused: false });
    expect(await settled("anna", mine.id)).toMatchObject({
      error: null,
      paused: false,
    });
    expect((await dates("anna")).dates.map(({ title }) => title)).toContain(
      "Neuer Titel",
    );
  });

  it.each([
    ["leads into a private network", "/redirect-private-tls", "unreachable"],
    [
      "leads to a service of Qatlas One",
      "/redirect-internal-tls",
      "unreachable",
    ],
    ["leads to an address without https", "/redirect-private", "insecure"],
    ["is larger than 5 MB", "/endless", "too-large"],
    ["is a page", "/page", "not-calendar"],
    ["is not there", "/fehlt.ics", "http-error"],
  ])("says so when its address %s", async (_, path, error) => {
    const { id, ...found } = await added("carl", address(path));
    expect(found).toMatchObject({ error, syncedAt: null });
    expect((await dates("carl")).calendars[0]).toMatchObject({
      state: "failed",
    });
    expect((await call("carl", "DELETE", `calendars/${id}`)).status).toBe(204);
  });

  it("shows the other dates beside a rule that never has one", async () => {
    const never = [
      "BEGIN:VEVENT",
      "UID:never",
      "DTSTART:19900101T000000Z",
      "RRULE:FREQ=SECONDLY;BYMONTH=2;BYMONTHDAY=30",
      "END:VEVENT",
    ].join("\r\n");
    await put(
      "/endlos.ics",
      calendar().replace("END:VCALENDAR", `${never}\r\nEND:VCALENDAR`),
    );
    const { id, error } = await added("carl", address("/endlos.ics"));
    expect(error).toBeNull();
    const shown = await dates("carl");
    expect(shown.calendars[0]).toMatchObject({
      state: "ready",
      incomplete: true,
    });
    expect(shown.dates).toHaveLength(3);
    expect((await call("carl", "DELETE", `calendars/${id}`)).status).toBe(204);
  });

  it("is not fetched for somebody who is locked", async () => {
    const before = (await fetches()).length;
    admin(
      `UPDATE app.auth_user SET locked_at = now() WHERE id = '${ids.anna}'`,
    );
    round(mine.id);
    const waiting = () =>
      sql(
        `SELECT count(*) FROM app.job WHERE key = '${sourceOf(mine.id)}' AND status IN ('queued', 'running')`,
      );
    expect(
      await waitFor(
        async () => waiting(),
        (it) => it === "0",
        30_000,
        200,
      ),
    ).toBe("0");
    expect((await fetches()).length).toBe(before);
    admin(`UPDATE app.auth_user SET locked_at = NULL WHERE id = '${ids.anna}'`);
  });
});

describe("limits", () => {
  it("takes ten calendars of a person, also when all come at once", async () => {
    const answers = await Promise.all(
      Array.from({ length: 13 }, (_, at) =>
        call("bert", "POST", "calendars", {
          name: `K${at}`,
          address: address(`/viele-${at}.ics`),
          color: "red",
        }),
      ),
    );
    const count = (status: number) =>
      answers.filter((it) => it.status === status).length;
    expect([count(201), count(409)]).toEqual([10, 3]);
    expect(await list("bert")).toHaveLength(10);
    const again = await call("anna", "POST", "calendars", {
      name: "Noch einmal",
      address: address(),
      color: "red",
    });
    expect(again.status).toBe(409);
  });

  it("fetches nothing more at once after 30 times in an hour", async () => {
    admin(
      `UPDATE app.auth_rate_limit SET count = 30 WHERE key = '${ids.anna}|/calendars'`,
    );
    const refused = await call("anna", "POST", `calendars/${mine.id}/sync`);
    expect(refused.status).toBe(429);
    expect(await refused.json()).toMatchObject({
      error: { limit: { name: "calendar_syncs", value: 30 } },
    });
    expect((await one("anna", mine.id)).syncing).toBe(false);
  });

  it("leaves nothing of a deleted account", () => {
    const people = `('${ids.anna}', '${ids.bert}')`;
    const sources = sql(
      `SELECT string_agg(quote_literal(source_id), ',') FROM app.other_calendar WHERE account_id IN ${people}`,
    );
    admin(
      `UPDATE app.auth_user SET locked_at = now(), deleted_at = now() WHERE id IN ${people}`,
    );
    expect(
      sql(
        `SELECT (SELECT count(*) FROM app.other_calendar WHERE account_id IN ${people}) + (SELECT count(*) FROM app.calendar_source WHERE id IN (${sources}))`,
      ),
    ).toBe("0");
  });
});
