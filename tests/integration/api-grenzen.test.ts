import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { DEFAULT_LIMIT_VALUES } from "@/lib/rate-limit/values";
import { createApiTokenValue } from "@/lib/tokens/token";
import { callByName, LEVEL_FIELDS } from "./forms";
import {
  baseUrl,
  compose,
  psql,
  psqlConnection,
  psqlSession,
  waitFor,
} from "./stack";

// The limits of the API: the counting in the database and what a caller sees of it. Most tests use
// tokens with limits of their own, so that a few requests are enough. Everything is created and
// removed with SQL.
const run = randomBytes(4).toString("hex");
const names = [
  "agent", // edits the project and owns most of the tokens
  "peer", // another member of the workspace
  "searcher", // only for the limits of an account
  "stranger", // in no workspace
  "outsider", // admin of another workspace
] as const;
type Name = (typeof names)[number];
const ids = Object.fromEntries(names.map((n) => [n, randomUUID()])) as Record<
  Name,
  string
>;
const ws = { own: randomUUID(), other: randomUUID() };
const project = randomUUID();

/** Account, request_limit, change_limit, concurrency_limit. */
const specs = {
  free: ["agent", null, null, null],
  wide: ["agent", 99_999, null, null],
  batcher: ["agent", 5, 12, null],
  entries: ["agent", null, 10, null],
  loop: ["agent", 3, null, null],
  single: ["agent", null, null, 1],
  spent: ["agent", 1, null, 1],
  search1: ["searcher", null, null, null],
  search2: ["searcher", null, null, null],
  search3: ["searcher", null, null, null],
  search4: ["searcher", null, null, null],
} satisfies Record<string, [Name, number | null, number | null, number | null]>;
type Token = keyof typeof specs;
const tokenNames = Object.keys(specs) as Token[];
const tokens = Object.fromEntries(
  tokenNames.map((n) => [n, { id: randomUUID(), ...createApiTokenValue() }]),
) as Record<Token, { id: string } & ReturnType<typeof createApiTokenValue>>;
const cookies = {} as Record<Name, string>;

const sql = (text: string) => psql("postgres", text);
const list = (values: string[]) => values.map((v) => `'${v}'`).join(",");

function send(
  headers: Record<string, string>,
  method: string,
  path: string,
  body?: object,
  key: string = randomUUID(),
) {
  return fetch(new URL(`/api/v1/${path}`, baseUrl), {
    method,
    headers: {
      ...headers,
      ...(method === "GET"
        ? {}
        : { "Content-Type": "application/json", "Idempotency-Key": key }),
    },
    body: body && JSON.stringify(body),
    redirect: "manual",
  });
}
const bearer = (token: Token) => ({
  Authorization: `Bearer ${tokens[token].token}`,
});
const get = (token: Token, path = "me") => send(bearer(token), "GET", path);

/** What a header tells about a limit, such as { r: "4", t: "12" }. */
function told(response: Response, header: string, limit: string) {
  const item = (response.headers.get(header) ?? "")
    .split(", ")
    .find((entry) => entry.startsWith(`"${limit}";`));
  if (!item) return null;
  return Object.fromEntries(
    item
      .split(";")
      .slice(1)
      .map((parameter) => parameter.split("=") as [string, string]),
  );
}
const left = (response: Response, limit: string) =>
  Number(told(response, "RateLimit", limit)?.r);
const quota = (response: Response, limit: string) =>
  Number(told(response, "RateLimit-Policy", limit)?.q);

async function refused(response: Response, name: string, value: number) {
  const { error } = await response.json();
  expect(response.status, JSON.stringify(error)).toBe(429);
  expect(error).toMatchObject({ code: "rate_limited", limit: { name, value } });
  expect(response.headers.get("retry-after")).toBe(
    String(error.limit.retryAfter),
  );
  return error;
}

type Counted = { allowed: boolean; available: number[]; taken: number[] };
/** Key, capacity, seconds until full, cost. */
type Counter = [string, number, number, number];
function counting(
  counters: Counter[],
  places: [string, number][] = [],
): string {
  const column = (index: number, type: string) =>
    `ARRAY[${counters.map((c) => (index ? c[index] : `'${c[0]}'`)).join(",")}]::${type}[]`;
  return `SELECT row_to_json(c) FROM app.consume_rate_limits(
    ${column(0, "text")}, ${column(1, "integer")}, ${column(2, "integer")}, ${column(3, "integer")},
    ${places.length ? `'${randomUUID()}'` : "NULL"},
    ARRAY[${places.map(([key]) => `'${key}'`).join(",")}]::text[],
    ARRAY[${places.map(([, most]) => most).join(",")}]::integer[], 30) c;`.replace(
    /\s+/g,
    " ",
  );
}
const count = (counters: Counter[], places?: [string, number][]): Counted =>
  JSON.parse(psql("buketz_app", counting(counters, places)));
const testKey = () => `test:${run}:${randomUUID()}`;

beforeAll(() => {
  const secret = compose([
    "exec",
    "-T",
    "app",
    "printenv",
    "BETTER_AUTH_SECRET",
  ]).trim();
  const sessions = names.map((n) => {
    const token = randomBytes(24).toString("hex");
    const signature = createHmac("sha256", secret)
      .update(token)
      .digest("base64");
    cookies[n] =
      `qatlas-one.session_token=${encodeURIComponent(`${token}.${signature}`)}`;
    return `('${randomUUID()}', now() + interval '1 hour', '${token}', now(), '${ids[n]}')`;
  });
  const role = (level: string, key: string) =>
    `(SELECT id FROM app.role WHERE workspace_id IS NULL AND level = '${level}' AND key = '${key}')`;
  const out = psqlSession(
    "postgres",
    `INSERT INTO app.auth_user (id, name, email, email_verified) VALUES
  ${names.map((n) => `('${ids[n]}', '${n}', '${n}-grenzen-${run}@qatlas-one.test', true)`).join(",")};
INSERT INTO app.auth_session (id, expires_at, token, updated_at, user_id) VALUES ${sessions.join(",")};
INSERT INTO app.workspace (id, name) VALUES ('${ws.own}', 'Grenzen 1 ${run}'), ('${ws.other}', 'Grenzen 2 ${run}');
INSERT INTO app.workspace_member (workspace_id, user_id, role_id) VALUES
  ('${ws.own}', '${ids.agent}', ${role("workspace", "member")}),
  ('${ws.own}', '${ids.peer}', ${role("workspace", "member")}),
  ('${ws.own}', '${ids.searcher}', ${role("workspace", "member")}),
  ('${ws.other}', '${ids.outsider}', ${role("workspace", "admin")});
INSERT INTO app.project (id, workspace_id, name) VALUES ('${project}', '${ws.own}', 'Grenzen');
INSERT INTO app.project_member (project_id, workspace_id, user_id, role_id) VALUES
  ('${project}', '${ws.own}', '${ids.agent}', ${role("project", "project_editor")});
INSERT INTO app.api_token (id, user_id, name, token_hash, prefix, request_limit, change_limit, concurrency_limit) VALUES
  ${tokenNames
    .map((n) => {
      const [account, ...limits] = specs[n];
      return `('${tokens[n].id}', '${ids[account]}', 'grenzen ${n} ${run}', '${tokens[n].hash}', '${tokens[n].displayPrefix}', ${limits.map((limit) => limit ?? "NULL").join(", ")})`;
    })
    .join(",")};`,
  );
  expect(out).not.toContain("ERROR");
});

afterAll(() => {
  psqlSession(
    "postgres",
    `DELETE FROM app.rate_limit_counter WHERE key LIKE 'test:${run}:%';
DELETE FROM app.rate_limit_place WHERE key LIKE 'test:${run}:%';
DELETE FROM app.workspace WHERE id IN ('${ws.own}', '${ws.other}');
DELETE FROM app.auth_user WHERE id IN (${list(Object.values(ids))});`,
  );
});

describe("counting", () => {
  it("takes everything or nothing", () => {
    const [a, b] = [testKey(), testKey()];
    expect(count([[b, 3, 3600, 3]]).allowed).toBe(true);
    const both = count([
      [a, 10, 3600, 5],
      [b, 3, 3600, 1],
    ]);
    expect(both.allowed).toBe(false);
    expect(both.available[0]).toBe(10);
    expect(both.available[1]).toBeCloseTo(0, 1);
    // The refused call has cost nothing.
    const alone = count([[a, 10, 3600, 10]]);
    expect(alone.allowed).toBe(true);
    expect(alone.available[0]).toBeCloseTo(0, 1);
  });

  it("takes a cost above the capacity as the whole capacity", () => {
    const key = testKey();
    const counted = count([[key, 10, 3600, 1000]]);
    expect(counted).toMatchObject({ allowed: true, available: [0] });
    expect(count([[key, 10, 3600, 1]]).allowed).toBe(false);
  });

  it("is shared by several processes that count at the same time", async () => {
    const [a, b] = [testKey(), testKey()];
    const answers = await Promise.all(
      Array.from({ length: 8 }, async (_, index) => {
        const session = psqlConnection();
        let out = "";
        session.stdout!.setEncoding("utf8");
        session.stdout!.on("data", (chunk: string) => (out += chunk));
        const over = new Promise((resolve) => session.once("close", resolve));
        const counters: Counter[] = [
          [a, 100, 3600, 1],
          [b, 1000, 3600, 1],
        ];
        // The order of the caller must not matter, or two of them wait for each other.
        const statement = counting(
          index % 2 ? counters : counters.toReversed(),
        );
        session.stdin!.end(`${statement}\n`.repeat(25));
        await over;
        return out;
      }),
    );
    const lines = answers.join("\n").split("\n").filter(Boolean);
    expect(answers.join()).not.toContain("ERROR");
    expect(lines).toHaveLength(200);
    expect(
      lines.filter((line) => (JSON.parse(line) as Counted).allowed),
    ).toHaveLength(100);
    // It fills up by one in four seconds meanwhile.
    const { available } = count([[b, 1000, 3600, 0]]);
    expect(available[0]).toBeGreaterThanOrEqual(900);
    expect(available[0]).toBeLessThan(910);
  });

  it("survives a clock that jumps", async () => {
    const key = testKey();
    const emptyAt = (interval: string) =>
      psql(
        "buketz_app",
        `UPDATE rate_limit_counter SET available = 0, updated_at = now() + interval '${interval}' WHERE key = '${key}'`,
      );
    count([[key, 60, 60, 60]]);
    // Counted before the clock went back by a day: it fills up from now on, not from tomorrow.
    emptyAt("1 day");
    expect(count([[key, 60, 60, 30]])).toMatchObject({
      allowed: false,
      available: [0],
    });
    await new Promise((resolve) => setTimeout(resolve, 1500));
    expect(count([[key, 60, 60, 1]]).allowed).toBe(true);
    // Forward by a year: full, not more.
    emptyAt("-1 year");
    expect(count([[key, 60, 60, 0]]).available).toEqual([60]);
  });

  it("limits what runs at the same time and forgets what a crash left behind", () => {
    const key = testKey();
    expect(count([], [[key, 2]])).toMatchObject({ allowed: true, taken: [0] });
    expect(count([], [[key, 2]])).toMatchObject({ allowed: true, taken: [1] });
    expect(count([], [[key, 2]])).toMatchObject({ allowed: false, taken: [2] });
    for (const interval of ["-1 second", "1 day"]) {
      psql(
        "buketz_app",
        `UPDATE rate_limit_place SET expires_at = now() + interval '${interval}' WHERE key = '${key}'`,
      );
      expect(count([], [[key, 2]]).taken, interval).toEqual([0]);
    }
    const counter = testKey();
    psql(
      "buketz_app",
      `UPDATE rate_limit_place SET expires_at = now() + interval '20 seconds' WHERE key = '${key}'`,
    );
    // Without a place the counter stays as it is.
    expect(count([[counter, 5, 3600, 5]], [[key, 2]]).allowed).toBe(false);
    expect(count([[counter, 5, 3600, 5]]).allowed).toBe(true);
  });

  it("removes what is full again or over", () => {
    const [old, recent] = [testKey(), testKey()];
    count([[old, 5, 60, 5]], [[old, 1]]);
    count([[recent, 5, 60, 5]], [[recent, 1]]);
    psqlSession(
      "buketz_app",
      `UPDATE rate_limit_counter SET updated_at = now() - interval '2 hours' WHERE key = '${old}';
UPDATE rate_limit_place SET expires_at = now() - interval '1 second' WHERE key = '${old}';
SELECT app.delete_unused_rate_limits();`,
    );
    for (const table of ["rate_limit_counter", "rate_limit_place"]) {
      expect(
        sql(
          `SELECT key FROM app.${table} WHERE key IN ('${old}', '${recent}')`,
        ),
      ).toBe(recent);
    }
  });
});

describe("a caller", () => {
  it("learns its limits from every answer, refusals included", async () => {
    const fine = await get("free");
    expect(fine.status).toBe(200);
    const missing = await get("free", `tasks/${randomUUID()}`);
    expect(missing.status).toBe(404);
    for (const response of [fine, missing]) {
      expect(quota(response, "requests")).toBe(DEFAULT_LIMIT_VALUES.requests);
      expect(left(response, "requests")).toBeGreaterThan(500);
      expect(told(response, "RateLimit", "requests")!.t).toMatch(/^\d+$/);
      expect(quota(response, "concurrent")).toBe(
        DEFAULT_LIMIT_VALUES.concurrent,
      );
      expect(told(response, "RateLimit", "changes")).toBeNull();
    }
    expect(quota(await get("free", "search?q=grenze"), "search")).toBe(
      DEFAULT_LIMIT_VALUES.search,
    );
    expect(
      quota(await get("free", `projects/${project}/export/tasks`), "exports"),
    ).toBe(DEFAULT_LIMIT_VALUES.exports);
  });

  it("gets the tighter limits of its token, but never wider ones", async () => {
    expect(quota(await get("single"), "concurrent")).toBe(1);
    expect(quota(await get("wide"), "requests")).toBe(
      DEFAULT_LIMIT_VALUES.requests,
    );
  });

  it("slows down only itself with an endless loop", async () => {
    let last = await get("loop");
    for (let n = 0; n < 9; n++) last = await get("loop");
    // Three a minute.
    await refused(last, "requests", 3);
    expect(Number(last.headers.get("retry-after"))).toBeLessThanOrEqual(20);
    expect((await get("free")).status).toBe(200);
    expect((await send({ Cookie: cookies.agent }, "GET", "me")).status).toBe(
      200,
    );
  });
});

describe("requests at the same time", () => {
  const occupy = (holder: string, places: number) =>
    sql(
      `INSERT INTO app.rate_limit_place (key, id, expires_at)
       SELECT '${holder}:concurrent', gen_random_uuid(), now() + interval '30 seconds' FROM generate_series(1, ${places})`,
    );
  const free = (holder: string) =>
    sql(
      `DELETE FROM app.rate_limit_place WHERE key = '${holder}:concurrent' RETURNING 1`,
    )
      .split("\n")
      .filter(Boolean).length;

  it("are limited per token and account and leave no place taken", async () => {
    const holder = `token:${tokens.single.id}`;
    for (const path of ["me", "none", `projects/${project}/export/tasks`]) {
      const response = await get("single", path);
      await response.arrayBuffer();
      // A download gives its place back once it is sent.
      expect(
        await waitFor(
          async () =>
            sql(
              `SELECT count(*) FROM app.rate_limit_place WHERE key = '${holder}:concurrent'`,
            ),
          (count) => count === "0",
          5_000,
          100,
        ),
        path,
      ).toBe("0");
    }
    occupy(holder, 1);
    // Taken for good: the call waits and is refused then.
    const began = Date.now();
    await refused(await get("single"), "concurrent", 1);
    expect(Date.now() - began).toBeGreaterThanOrEqual(9_000);
    expect((await get("free")).status).toBe(200);
    expect(free(holder)).toBe(1);
    expect((await get("single")).status).toBe(200);

    const account = `account:${ids.agent}`;
    const most = DEFAULT_LIMIT_VALUES.concurrent * 3;
    occupy(account, most);
    await refused(await get("free"), "concurrent", most);
    expect((await send({ Cookie: cookies.agent }, "GET", "me")).status).toBe(
      200,
    );
    free(account);
  });

  it("wait for a place that another process gives back", async () => {
    const holder = `token:${tokens.single.id}`;
    occupy(holder, 1);
    let answered = false;
    const calls = Promise.all([get("single"), get("single"), get("single")]);
    void calls.finally(() => (answered = true));
    await new Promise((resolve) => setTimeout(resolve, 1_500));
    expect(answered).toBe(false);
    expect(free(holder)).toBe(1);
    expect((await calls).map(({ status }) => status)).toEqual([200, 200, 200]);
  });

  it("are refused at once when another limit is used up as well", async () => {
    const holder = `token:${tokens.spent.id}`;
    // One request a minute.
    expect((await get("spent")).status).toBe(200);
    occupy(holder, 1);
    const began = Date.now();
    await refused(await get("spent"), "requests", 1);
    expect(Date.now() - began).toBeLessThan(8_000);
    free(holder);
  });
});

describe("changes", () => {
  const forget = (token: Token) =>
    sql(
      `DELETE FROM app.rate_limit_counter WHERE key = 'token:${tokens[token].id}:changes'`,
    );

  it("cost one each in a batch, which is one request", async () => {
    const operations = Array.from({ length: 8 }, (_, index) => ({
      method: "POST",
      path: `/api/v1/projects/${project}/tasks`,
      body: { title: `Grenze ${index}` },
    }));
    const key = randomUUID();
    const post = () =>
      send(bearer("batcher"), "POST", "batch", { operations }, key);
    const first = await post();
    expect(first.status).toBe(200);
    expect(left(first, "requests")).toBe(4);
    // One more every five seconds.
    expect(left(first, "changes")).toBeGreaterThanOrEqual(4);
    expect(left(first, "changes")).toBeLessThanOrEqual(6);
    const again = await post();
    expect(await again.json()).toEqual(await first.json());
    expect(left(again, "changes")).toBeGreaterThanOrEqual(4);
    expect(
      sql(
        `SELECT count(*) FROM app.task WHERE workspace_id = '${ws.own}' AND title LIKE 'Grenze %'`,
      ),
    ).toBe("8");
  });

  it("cost one per entry where one call writes many", async () => {
    const make = async (path: string, name: string) => {
      const response = await send(bearer("free"), "POST", path, { name });
      const body = await response.json();
      expect(response.status, JSON.stringify(body)).toBe(201);
      return body.id as string;
    };
    const base = await make(`workspaces/${ws.own}/bases`, "Grenzen");
    const table = await make(`bases/${base}/tables`, "Einträge");
    const write = (count: number, key: string) =>
      send(
        bearer("entries"),
        "POST",
        `bases/${base}/tables/${table}/entries/batch`,
        { entries: Array.from({ length: count }, () => ({})) },
        key,
      );
    const key = randomUUID();
    const first = await write(6, key);
    expect(first.status).toBe(200);
    expect(left(first, "changes")).toBe(4);
    // The stored answer costs nothing.
    const repeated = await write(6, key);
    expect(repeated.status).toBe(200);
    expect(left(repeated, "changes")).toBeGreaterThanOrEqual(4);
    const next = randomUUID();
    await refused(await write(9, next), "changes", 10);
    const written = () =>
      sql(`SELECT count(*) FROM app.base_entry WHERE base_id = '${base}'`);
    expect(written()).toBe("6");
    // The refusal was not stored.
    forget("entries");
    expect((await write(9, next)).status).toBe(200);
    expect(written()).toBe("15");
    // More than the limit ever allows still goes through once it is full.
    forget("entries");
    const large = await write(20, randomUUID());
    expect(large.status).toBe(200);
    expect(left(large, "changes")).toBe(0);
  });
});

describe("the values of the instance", () => {
  const setting = "api.limits";
  let before = "";

  beforeAll(async () => {
    before = sql(
      `SELECT value FROM app.instance_setting WHERE key = '${setting}'`,
    );
    const value = JSON.stringify({
      ...DEFAULT_LIMIT_VALUES,
      search: 10,
      concurrent: 20,
    });
    sql(`INSERT INTO app.instance_setting (key, value) VALUES ('${setting}', '${value}')
      ON CONFLICT (key) DO UPDATE SET value = excluded.value, updated_at = clock_timestamp()`);
    // Every process keeps them for a few seconds.
    const known = await waitFor(
      async () => quota(await get("free", "search?q=grenze"), "search"),
      (value) => value === 10,
      30_000,
      1_000,
    );
    expect(known).toBe(10);
  });

  afterAll(async () => {
    sql(
      before
        ? `UPDATE app.instance_setting SET value = '${before}', updated_at = clock_timestamp() WHERE key = '${setting}'`
        : `DELETE FROM app.instance_setting WHERE key = '${setting}'`,
    );
    // The tests after these ones expect the usual values.
    await new Promise((resolve) => setTimeout(resolve, 6_000));
  });

  it("reach every token, whose own one stays", async () => {
    expect(quota(await get("free"), "concurrent")).toBe(20);
    expect(quota(await get("single"), "concurrent")).toBe(1);
  });

  it("allow an account three times what one of its tokens gets", async () => {
    const search = async (token: Token) => {
      const answers: Response[] = [];
      for (let n = 0; n < 10; n++) {
        answers.push(await get(token, "search?q=grenze"));
      }
      return answers;
    };
    const three = await Promise.all(
      (["search1", "search2", "search3"] as const).map(search),
    );
    expect(three.flat().map(({ status }) => status)).toEqual(
      Array(30).fill(200),
    );
    // The fourth has used nothing of its own yet.
    const stopped = (await search("search4")).find(
      ({ status }) => status === 429,
    );
    expect(stopped).toBeDefined();
    await refused(stopped!, "search", 30);
    // The person behind them searches on.
    const person = await send(
      { Cookie: cookies.searcher },
      "GET",
      "search?q=grenze",
    );
    expect(person.status).toBe(200);
    expect(quota(person, "requests")).toBe(DEFAULT_LIMIT_VALUES.appRequests);
    expect(left(person, "search")).toBe(9);
  });

  it("are changed by nobody but an instance admin", () => {
    for (const name of names) {
      const out = asAccount(
        ids[name],
        `SELECT app.change_instance_setting('${setting}', '{}', NULL);`,
      );
      expect(out, name).toContain("only an instance admin");
    }
  });
});

/** A transaction of the runtime role for the account, undone at the end. */
function asAccount(account: string, statements: string, token = ""): string {
  return psqlSession(
    "buketz_app",
    `BEGIN;
SELECT set_config('buketz.acting_account', '${account}', true), set_config('buketz.acting_token', '${token}', true) \\g /dev/null
${statements}
ROLLBACK;`,
  );
}

describe("the limits of a token", () => {
  const { id } = tokens.loop;
  const read = `SELECT 'read ' || count(*) FROM api_token WHERE id = '${id}' AND request_limit = 3;`;
  const widen = `WITH changed AS (UPDATE api_token SET request_limit = NULL WHERE id = '${id}' RETURNING 1)
SELECT 'changed ' || count(*) FROM changed;`;

  it("are seen and changed by nobody else", () => {
    for (const name of ["peer", "stranger", "outsider"] as const) {
      expect(asAccount(ids[name], `${read}\n${widen}`), name).toBe(
        "read 0\nchanged 0",
      );
    }
    expect(asAccount(ids.agent, read)).toBe("read 1");
  });

  it("are changed by the account in person, not by the token itself", () => {
    expect(asAccount(ids.agent, widen)).toBe("changed 1");
    expect(asAccount(ids.agent, widen, id)).toBe("changed 0");
    expect(
      asAccount(
        ids.agent,
        `INSERT INTO api_token (user_id, name, token_hash, prefix) VALUES ('${ids.agent}', 'x', '${run}', 'x');`,
        id,
      ),
    ).toContain("row-level security");
  });

  it("are chosen on the page of the tokens, which names them", async () => {
    const page = "/konto/tokens";
    const create = (requests: string) =>
      callByName("createTokenAction", page, cookies.peer, [
        ["name", `Eng ${run}`],
        ["scope", "all"],
        ["requests", requests],
        ["concurrent", "2"],
        ...LEVEL_FIELDS,
      ]);
    expect(await create("0")).toContain("keine zulässige Zahl");
    const created = await create("70");
    const listed = await fetch(new URL(page, baseUrl), {
      headers: { Cookie: cookies.peer },
    });
    expect((await listed.text()).replaceAll("<!-- -->", "")).toContain(
      "Höchstens 70 Anfragen je Minute, 2 gleichzeitige Anfragen",
    );
    const token = created.match(/bkt_[A-Za-z0-9_-]{43}/)![0];
    const me = await send({ Authorization: `Bearer ${token}` }, "GET", "me");
    expect(quota(me, "requests")).toBe(70);
    expect(quota(me, "concurrent")).toBe(2);
  });
});
