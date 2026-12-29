import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createAgent, deleteAgent } from "@/lib/agents";
import {
  changeApiToken,
  createApiToken,
  revokeApiToken,
  type TokenExpiry,
} from "@/lib/tokens";
import { messageOf, rpc } from "./mcp-client";
import {
  acting,
  admin,
  as,
  call,
  ids,
  ok,
  openSessions,
  setUp,
  sql,
  status,
  team,
  tearDown,
  ws,
} from "./persoenlicher-bereich-daten";
import { loggedBy } from "./protokoll-daten";
import { psql, waitFor } from "./stack";

// The end of a token: from then on it is worth as little as a revoked one, until its account gives it a later one.
vi.mock("@/lib/db", async () => import("./psql-db"));
vi.mock("@/lib/auth/access", () => ({
  getSessionFor: (headers: Headers) => ({
    user: { id: headers.get("x-account") },
    session: { id: headers.get("x-account") },
  }),
}));

type Token = { id: string; token: string };
const everything = {
  ...{ readOnly: false, allWorkspaces: true },
  ...{ workspaceIds: [], projectIds: [], teamspaceIds: [], baseIds: [] },
};
async function create(expiry?: TokenExpiry, agentId?: string): Promise<Token> {
  const made = await createApiToken(as("member"), {
    ...{ ...everything, name: "Laptop", expiry, agentId },
  });
  if (made.status !== "created") throw new Error(made.status);
  return { id: made.summary.id, token: made.token };
}
const stored = ({ id }: Token, column: string) =>
  sql(`SELECT ${column} FROM app.api_token WHERE id = '${id}'`);
const change = (token: Token, expiry?: TokenExpiry, name = "Laptop") =>
  changeApiToken(as("member"), token.id, {
    ...{ ...everything, name, expiry },
    version: Number(stored(token, "version")),
  });
/** As if the time had passed. */
const expire = ({ id }: Token) =>
  sql(`UPDATE app.api_token SET expires_at = now() WHERE id = '${id}'`);

async function refusal(response: Promise<Response>): Promise<string> {
  const answer = await response;
  return `${answer.status} ${(await answer.json()).error?.code}`;
}
const me = (token: Token) => call(token, "GET", "/me");
const endOf = async (token: Token) =>
  (await ok<{ token: { expiresAt: string | null } }>(me(token))).token
    .expiresAt;
const DAY = 86_400_000;
const daysLeft = (end: string | null) =>
  Math.round((Date.parse(end!) - Date.now()) / DAY);

beforeAll(async () => {
  setUp();
  openSessions();
  await ok(call("member", "PUT", `/workspaces/${ws.own}/personal-area`));
});
afterAll(tearDown);

describe("a token", () => {
  it("is refused with a code of its own once it is over, and works again when extended", async () => {
    const token = await create("7d");
    const hash = stored(token, "token_hash");
    expect(daysLeft(await endOf(token))).toBe(7);
    expire(token);
    const files = `/projects/${team.project}/files?name=a.txt`;
    expect(await refusal(me(token))).toBe("401 token_expired");
    expect(await refusal(call(token, "POST", files, "x"))).toBe(
      "401 token_expired",
    );
    const answer = await rpc(
      { Authorization: `Bearer ${token.token}` },
      "tools/list",
    );
    expect(answer.status).toBe(401);
    expect(messageOf(answer).error.data.code).toBe("token_expired");

    // It can still be changed, and that alone does not bring it back.
    expect(await change(token, undefined, "Server")).toMatchObject({
      status: "changed",
      summary: { name: "Server" },
    });
    expect(await refusal(me(token))).toBe("401 token_expired");
    expect(await change(token, "30d")).toMatchObject({ status: "changed" });
    expect(daysLeft(await endOf(token))).toBe(30);
    expect(await status(call(token, "POST", files, "x"))).toBe(201);
    expect(stored(token, "token_hash")).toBe(hash);
  });

  it("ends after 90 days unless something else is chosen, or never", async () => {
    expect(daysLeft(await endOf(await create()))).toBe(90);
    const token = await create("never");
    expect(await endOf(token)).toBeNull();
    // One from before.
    expect(
      (await ok<{ token: object }>(call("member", "GET", "/me"))).token,
    ).toMatchObject({ name: "privat", expiresAt: null });
  });

  it("lasts to the end of a day in the time zone of its account", async () => {
    sql(`INSERT INTO app.account_time_zone (account_id, time_zone, chosen) VALUES ('${ids.member}', 'America/New_York', true)
      ON CONFLICT (account_id) DO UPDATE SET time_zone = excluded.time_zone`);
    const token = await create({ until: "2035-07-31" });
    expect(await endOf(token)).toMatch(/^2035-08-01T03:59:59\.999/);
    expect(await change(token, { until: "2020-01-01" })).toEqual({
      status: "invalid_expiry",
    });
  });

  it("keeps its end exactly while something else changes", async () => {
    const token = await create("never");
    const at = "2035-01-01 10:20:30.123456+00";
    sql(
      `UPDATE app.api_token SET expires_at = '${at}' WHERE id = '${token.id}'`,
    );
    expect(await change(token, undefined, "Server")).toMatchObject({
      status: "changed",
    });
    expect(stored(token, `expires_at = '${at}'`)).toBe("t");
    // A change from before another end is refused like any other.
    const before = Number(stored(token, "version"));
    await change(token, "12m");
    expect(
      await changeApiToken(as("member"), token.id, {
        ...{ ...everything, name: "Laptop", version: before },
      }),
    ).toEqual({ status: "version_conflict" });
  });

  it("does not come back once it is revoked, also when it was over before", async () => {
    const agent = await createAgent(as("member"), { name: "Abschied" });
    if (agent.status !== "created") throw new Error(agent.status);
    const byHand = await create("7d");
    const withAgent = await create("7d", agent.agent.id);
    const withPassword = await create("7d");
    for (const token of [byHand, withAgent, withPassword]) expire(token);
    expect(await revokeApiToken(as("member"), byHand.id)).toEqual({
      status: "revoked",
    });
    expect(await deleteAgent(as("member"), agent.agent.id)).toEqual({
      status: "deleted",
    });
    sql(`INSERT INTO app.auth_account (account_id, provider_id, user_id, password, updated_at)
      VALUES ('${ids.member}', 'credential', '${ids.member}', 'before', now())`);
    // Takes the token of the setup along, which nothing below uses.
    psql(
      "buketz_app",
      `UPDATE auth_account SET password = 'after', revoke_tokens = true WHERE user_id = '${ids.member}'`,
    );
    // And the session.
    sql(`INSERT INTO app.auth_session (id, expires_at, token, updated_at, user_id)
      VALUES ('${ids.member}', now() + interval '1 hour', '${ids.member}', now(), '${ids.member}')`);
    for (const token of [byHand, withAgent, withPassword]) {
      expect(await change(token, "30d")).toEqual({ status: "already_revoked" });
      expect(await refusal(me(token))).toBe("401 unauthenticated");
    }
  });
});

describe("what asks for the rights of a token", () => {
  const actingAs = (id: string) =>
    `SELECT set_config('buketz.acting_token', '${id}', true) \\g /dev/null`;
  /** Every function that judges the acting token, also those that the app may not call itself. */
  const answers = ({ id }: Token): Record<string, boolean> =>
    JSON.parse(
      admin(`BEGIN;
SELECT set_config('buketz.acting_account', '${ids.member}', true) \\g /dev/null
${actingAs(id)}
SELECT json_build_object(
  'writes', NOT app.acting_token_is_read_only(),
  'unscoped', app.token_is_unscoped(),
  'workspace', app.token_covers_workspace('${ws.own}'),
  'kinds', app.token_covers_workspace('${ws.own}', '{project}'),
  'reaches', app.token_reaches_workspace('${ws.own}'),
  'place', EXISTS (SELECT 1 FROM app.acting_token_covers('${team.project}', '${ws.own}', 'project.view')),
  'lost place', app.token_covered_place('${team.project}', 'project'),
  'leaves', app.token_leaves('${ws.own}', 'projects.create'),
  'own', app.may_create_own('${ws.own}', 'project'),
  'member', app.is_workspace_member('${ws.own}'),
  'permission', app.has_place_permission('${team.project}', 'project.edit'),
  'claim', app.claim_holds('${team.task}', '${ids.member}', '${id}', now() + interval '1 hour'));
ROLLBACK;`),
    );
  /** What row level security leaves of the tables. */
  const rows = ({ id }: Token) =>
    acting(
      "member",
      `${actingAs(id)}
SELECT concat_ws(' ', (SELECT count(*) > 0 FROM app.workspace), (SELECT count(*) > 0 FROM app.project),
  (SELECT count(*) > 0 FROM app.task), (SELECT count(*) > 0 FROM app.page), (SELECT count(*) > 0 FROM app.file));`,
    );

  it("gets the same for an expired one as for a revoked one: nothing", async () => {
    const token = await create("7d");
    const valid = answers(token);
    const all = (answer: boolean) =>
      Object.fromEntries(Object.keys(valid).map((name) => [name, answer]));
    expect(valid).toEqual(all(true));
    expect(rows(token)).toBe("t t t t t");
    expire(token);
    expect(answers(token)).toEqual(all(false));
    expect(rows(token)).toBe("f f f f f");
    await change(token, "never");
    expect(answers(token)).toEqual(all(true));
    await revokeApiToken(as("member"), token.id);
    expect(answers(token)).toEqual(all(false));
  });

  /**
   * Whatever asks a token for revoked_at alone lets an expired one through. So everything asks app.token_is_live, except
   * these.
   */
  const ONLY_REVOKED: Record<string, string> = {
    api_token_keep_restriction: "an expired token can still be changed",
    "api_token_update on api_token": "an expired token can still be changed",
    "api_token_agent_update on api_token":
      "an expired token can still be changed",
    check_agent_end: "a later end must not bring back one of a deleted agent",
    delete_workspace_agent:
      "revokes expired ones too, so that they never come back",
    fit_agent_tokens: "an expired token goes on by the same rule once extended",
    follow_password: "revokes expired ones too, so that they never come back",
    hand_over_bases: "an expired token reads on from there once it is extended",
    hand_over_projects_outside_agents:
      "an expired token reads on from there once it is extended",
    is_api_token_expired: "tells an expired token from a revoked one",
    lock_account: "revokes expired ones too, so that they never come back",
  };

  it("asks whether it is valid, not only whether it is revoked", () => {
    const definitions: { name: string; text: string }[] = JSON.parse(
      sql(`SELECT json_agg(json_build_object('name', d.name, 'text', d.text)) FROM (
        SELECT p.proname::text AS name, pg_get_functiondef(p.oid) AS text FROM pg_proc p
         WHERE p.pronamespace = 'app'::regnamespace AND p.prokind IN ('f', 'p')
           AND (p.prosrc ~ '\\mapi_token\\M' OR pg_get_function_arguments(p.oid) ~ '\\mapi_token\\M' OR EXISTS (
             SELECT 1 FROM pg_trigger t WHERE t.tgfoid = p.oid AND t.tgrelid = 'app.api_token'::regclass))
        UNION ALL
        SELECT format('%s on %s', o.polname, c.relname),
               concat_ws(' ', pg_get_expr(o.polqual, o.polrelid), pg_get_expr(o.polwithcheck, o.polrelid))
          FROM pg_policy o JOIN pg_class c ON c.oid = o.polrelid
         WHERE c.relnamespace = 'app'::regnamespace) d`),
    );
    expect(definitions.map(({ name }) => name)).toEqual(
      expect.arrayContaining(["find_api_token", "acting_token_covers"]),
    );
    const found = definitions
      .filter(({ text }) =>
        /\brevoked_at\s+is\b/i.test(text.replace(/--.*/g, "")),
      )
      .map(({ name }) => name);
    expect(
      [...new Set(found)].sort(),
      "use app.token_is_live, or give the reason above",
    ).toEqual(Object.keys(ONLY_REVOKED).sort());
  });
});

describe("what runs with a token", () => {
  const path = `/tasks/${team.task}`;
  const claim = async () =>
    (await ok<{ claim: object | null }>(call("colleague", "GET", path))).claim;
  const swept = () =>
    waitFor(
      async () =>
        sql(
          `SELECT count(*) FROM app.task_claim WHERE task_id = '${team.task}'`,
        ),
      (count) => count === "0",
      30_000,
      300,
    );

  it("gives a claimed task back for good, by itself and when its end is brought forward", async () => {
    const forward = await create("7d");
    await ok(call(forward, "POST", `${path}/claim`, {}), 201);
    expire(forward);
    expect(await claim()).toBeNull();
    expect(await swept()).toBe("0");
    await change(forward, "7d");
    expect(await claim()).toBeNull();

    const soon = await create("7d");
    sql(
      `UPDATE app.api_token SET expires_at = now() + interval '8 seconds' WHERE id = '${soon.id}'`,
    );
    await ok(call(soon, "POST", `${path}/claim`, {}), 201);
    expect(await claim()).not.toBeNull();
    expect(await swept()).toBe("0");
  });

  it("closes the stream of changes", async () => {
    const token = await create("7d");
    const open = () =>
      call(token, "GET", `/workspaces/${ws.own}/changes/stream`);
    const stream = await open();
    expect(stream.status).toBe(200);
    expire(token);
    // Nobody tells the stream, it looks for itself every 20 seconds.
    expect(await stream.text()).toContain('{"reason":"unauthenticated"}');
    expect(await refusal(open())).toBe("401 token_expired");
  });
});

it("the most tokens are counted without expired ones, which need room to come back", async () => {
  const old = await create("7d");
  expire(old);
  const room =
    50 -
    Number(
      sql(
        `SELECT count(*) FROM app.api_token WHERE user_id = '${ids.member}' AND app.token_is_live(revoked_at, expires_at)`,
      ),
    );
  const fill = (count: number, end: string) =>
    sql(`INSERT INTO app.api_token (user_id, agent_id, name, token_hash, prefix, expires_at)
      SELECT t.user_id, t.agent_id, 'Voll', gen_random_uuid()::text, 'x', ${end}
        FROM app.api_token t, generate_series(1, ${count}) WHERE t.id = '${old.id}'`);
  fill(3, "now()");
  fill(room - 1, "NULL");
  const last = await create("7d");
  await expect(create("7d")).rejects.toThrow("limit_reached");
  expect(await change(old, "7d")).toEqual({ status: "limit_reached" });
  expect(await change(old)).toMatchObject({ status: "changed" });
  expect(await change(last, "30d")).toMatchObject({ status: "changed" });
  expire(last);
  expect(await change(old, "7d")).toMatchObject({ status: "changed" });
});

describe("the audit log", () => {
  it("tells of the end that is set and changed, not of the token that is over", async () => {
    const whole = { readOnly: false, places: null };
    let token: Token | undefined;
    const told = async (fn: () => unknown) =>
      (await loggedBy(ws.own, fn))
        .filter(({ kind }) => kind === "token")
        .map(({ after }) => after);
    sql(
      `DELETE FROM app.api_token WHERE label = 'Voll' AND user_id = '${ids.member}'`,
    );
    const [made] = await told(async () => (token = await create("7d")));
    expect(made).toEqual({ ...whole, expiresAt: expect.any(String) });
    expect(daysLeft(made!.expiresAt as string)).toBe(7);
    const [later] = await told(() => change(token!, "30d"));
    expect(daysLeft(later!.expiresAt as string)).toBe(30);
    expect(await told(() => change(token!, undefined, "Server"))).toEqual([]);
    expect(await told(() => expire(token!))).toEqual([]);
    expect(await told(() => me(token!))).toEqual([]);
    expect(await told(() => change(token!, "never"))).toEqual([whole]);
  });
});
