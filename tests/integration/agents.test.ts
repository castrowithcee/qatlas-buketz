import { randomUUID } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { deleteAccount } from "@/lib/accounts/administration";
import {
  changeAgent,
  createAgent,
  deleteAgent,
  listAgents,
} from "@/lib/agents";
import { getAuditFilterChoices, listAuditLines } from "@/lib/audit";
import { getBaseHistoryChoices } from "@/lib/bases/history-choices";
import {
  createApiToken,
  listApiTokens,
  revokeApiToken,
  type CreateApiTokenInput,
} from "@/lib/tokens";
import {
  actor,
  admin,
  as,
  call,
  ids,
  newPage,
  ok,
  openSessions,
  role,
  setUp,
  sql,
  status,
  team,
  tearDown,
  tokens,
  ws,
  type Name,
} from "./persoenlicher-bereich-daten";
import { compose, psqlSession } from "./stack";

// Agents of an account: their tokens come and go, what they did names the agent.
vi.mock("@/lib/db", async () => import("./psql-db"));
vi.mock("@/lib/auth/access", () => ({
  checkInstanceAdmin: (headers: Headers) => ({
    ok: true,
    session: { user: { id: headers.get("x-account") } },
  }),
  getSessionFor: (headers: Headers) => ({
    user: { id: headers.get("x-account") },
    session: { id: headers.get("x-account") },
  }),
}));
vi.mock("@/lib/auth/server", () => ({
  unusablePasswordHash: vi.fn(),
  sendPasswordResetByAdmin: vi.fn(),
}));

const newAgent = async (who: Name, name: string, description?: string) => {
  const result = await createAgent(as(who), { name, description });
  if (result.status !== "created") throw new Error(result.status);
  return result.agent;
};
const tokenInput = (name: string, agentId?: string): CreateApiTokenInput => ({
  ...{ name, agentId, readOnly: false, allWorkspaces: true },
  ...{ workspaceIds: [], projectIds: [], teamspaceIds: [], baseIds: [] },
});
const newToken = async (who: Name, name: string, agentId?: string) => {
  const result = await createApiToken(as(who), tokenInput(name, agentId));
  if (result.status !== "created") throw new Error(result.status);
  const { id, agent } = result.summary;
  return { id, agent, token: result.token };
};
type Token = Awaited<ReturnType<typeof newToken>>;
type Me = {
  token: { id: string; name: string } | null;
  agent: { id: string; name: string; description: string } | null;
};
const me = (who: Name | Token) => ok<Me>(call(who, "GET", "/me"));
/** With a session of the runtime role for the account, or for its token. */
const raw = (who: Name, statement: string, token?: string) =>
  psqlSession(
    "buketz_app",
    `BEGIN;
SELECT set_config('buketz.acting_account', '${ids[who]}', true) \\g /dev/null
${token ? `SELECT set_config('buketz.acting_token', '${token}', true) \\g /dev/null` : ""}
${statement}
ROLLBACK;`,
  );
/** How many rows of the agents a statement changes. */
const changes = (who: Name, change: string, token?: string) =>
  raw(
    who,
    `WITH u AS (UPDATE app.agent SET ${change} RETURNING 1) SELECT 'rows ' || count(*) FROM u;`,
    token,
  );

beforeAll(() => {
  setUp();
  // The owner reads the audit log, the member makes a table.
  admin(`INSERT INTO app.auth_two_factor (secret, backup_codes, user_id, verified) VALUES ('s', 'b', '${ids.owner}', true);
UPDATE app.auth_user SET two_factor_enabled = true WHERE id = '${ids.owner}';
UPDATE app.place_member SET role_id = ${role("project_manager")} WHERE place_id = '${team.base}' AND user_id = '${ids.member}';`);
  openSessions();
});
afterAll(tearDown);

describe("a token", () => {
  it("belongs to one agent, which GET /me names next to the token", async () => {
    const agent = await newAgent("colleague", "Paula", "Übersetzt");
    const laptop = await newToken("colleague", "Laptop", agent.id);
    const server = await newToken("colleague", "Server", agent.id);
    for (const [token, name] of [
      [laptop, "Laptop"],
      [server, "Server"],
    ] as const) {
      expect(await me(token)).toMatchObject({
        token: { id: token.id, name },
        agent: { id: agent.id, name: "Paula", description: "Übersetzt" },
      });
    }
    const listed = await listApiTokens(as("colleague"));
    expect(listed).toMatchObject({
      tokens: expect.arrayContaining([
        expect.objectContaining({
          ...{ id: laptop.id, name: "Laptop" },
          agent: { id: agent.id, name: "Paula" },
        }),
      ]),
    });
  });

  it("without an agent gets one of its own, numbered when the name is taken", async () => {
    await newAgent("colleague", "Nachtlauf");
    const token = await newToken("colleague", "nachtlauf");
    expect(await me(token)).toMatchObject({
      token: { name: "nachtlauf" },
      agent: { name: "nachtlauf (2)" },
    });
  });

  it("is only given to an own agent that is not deleted", async () => {
    const foreign = await newAgent("friend", "Fremd");
    const gone = await newAgent("colleague", "Weg");
    expect(await deleteAgent(as("colleague"), gone.id)).toEqual({
      status: "deleted",
    });
    for (const agentId of [foreign.id, gone.id, randomUUID()]) {
      expect(
        await createApiToken(as("colleague"), tokenInput("Laptop", agentId)),
      ).toEqual({ status: "agent_not_found" });
      // Nor past the app, and nothing tells which of them exists.
      expect(
        raw(
          "colleague",
          `INSERT INTO app.api_token (user_id, agent_id, name, token_hash, prefix) VALUES ('${ids.colleague}', '${agentId}', 'x', 'x', 'x');`,
        ),
      ).toContain("the token needs an agent of its account");
    }
    const own = await newAgent("colleague", "Zieht um");
    expect(
      raw(
        "colleague",
        `UPDATE app.api_token SET agent_id = '${own.id}' WHERE user_id = '${ids.colleague}';`,
      ),
    ).toContain("permission denied");
  });
});

describe("managing agents", () => {
  it("shows and changes only the own ones", async () => {
    const agent = await newAgent("friend", "Verborgen");
    const seen = await listAgents(as("colleague"));
    expect(JSON.stringify(seen)).not.toContain(agent.id);
    expect(
      await changeAgent(as("colleague"), agent.id, { name: "Meiner" }),
    ).toEqual({ status: "not_found" });
    expect(await deleteAgent(as("colleague"), agent.id)).toEqual({
      status: "not_found",
    });
    // The name of somebody else's agent is free and not told to be there.
    expect((await newAgent("colleague", "Verborgen")).name).toBe("Verborgen");

    const count = `SELECT 'sees ' || count(*) FROM app.agent WHERE id = '${agent.id}';`;
    expect(raw("friend", count)).toContain("sees 1");
    expect(raw("colleague", count)).toContain("sees 0");
    expect(raw("instance", count)).toContain("sees 0");
    expect(
      changes("colleague", `name = 'x' WHERE id = '${agent.id}'`),
    ).toContain("rows 0");
    expect(
      raw(
        "colleague",
        `INSERT INTO app.agent (user_id, name) VALUES ('${ids.friend}', 'Untergeschoben');`,
      ),
    ).toContain("row-level security");
  });

  it("is refused with a token, which sees its own agent alone", async () => {
    const agent = await newAgent("friend", "Mit Token");
    const { id, token } = await newToken("friend", "Laptop", agent.id);
    const headers = new Headers({
      "x-account": ids.friend,
      authorization: `Bearer ${token}`,
    });
    for (const { status: refused } of [
      await listAgents(headers),
      await createAgent(headers, { name: "Neu" }),
      await changeAgent(headers, agent.id, { name: "Neu" }),
      await deleteAgent(headers, agent.id),
    ]) {
      expect(refused).toBe("token_not_allowed");
    }
    expect(
      raw("friend", "SELECT string_agg(name, ',') FROM app.agent;", id),
    ).toBe("Mit Token");
    expect(changes("friend", "name = 'Neu'", id)).toContain("rows 0");
    expect(
      raw(
        "friend",
        `INSERT INTO app.agent (user_id, name) VALUES ('${ids.friend}', 'Neu');`,
        id,
      ),
    ).toContain("row-level security");
  });

  it("allows a name once, in upper or lower case, and again after a deletion", async () => {
    const agent = await newAgent("friend", "Einmalig");
    const other = await newAgent("friend", "Zweiter");
    expect(await createAgent(as("friend"), { name: "EINMALIG" })).toEqual({
      status: "name_taken",
    });
    expect(
      await changeAgent(as("friend"), other.id, { name: "einmalig" }),
    ).toEqual({ status: "name_taken" });
    // Its own in another case.
    expect(
      await changeAgent(as("friend"), agent.id, { name: "EinMalig" }),
    ).toMatchObject({ status: "changed", agent: { name: "EinMalig" } });
    await deleteAgent(as("friend"), agent.id);
    expect(
      await changeAgent(as("friend"), agent.id, { name: "Zurück" }),
    ).toEqual({ status: "not_found" });
    expect((await newAgent("friend", "Einmalig")).id).not.toBe(agent.id);
    const listed = await listAgents(as("friend"));
    if (listed.status !== "ok") throw new Error(listed.status);
    const listedIds = listed.agents.map(({ id }) => id);
    expect(listedIds).toContain(other.id);
    expect(listedIds).not.toContain(agent.id);
  });

  it("cannot delete an agent and leave it a valid token", async () => {
    const agent = await newAgent("friend", "Mit Zugang");
    await newToken("friend", "Laptop", agent.id);
    expect(
      raw(
        "friend",
        `UPDATE app.agent SET deleted_at = now() WHERE id = '${agent.id}';`,
      ),
    ).toContain("has no valid token");
  });
});

type Doc = Record<string, never> & { id: string; version: number };
type Listed<T> = { data: T[] };
type Acted = { type: string; tokenName: string | null } | null;

describe("what an agent did", () => {
  const made = {} as Record<"task" | "claimed" | "trashed" | "page", string>;
  let agentId = "";
  let first: Token;
  let second: Token;
  let table = "";
  let field = "";
  const project = `/projects/${team.project}`;
  const entries = () => `/bases/${team.base}/tables/${table}/entries`;
  const newTask = (token: Token, title: string) =>
    ok<Doc>(call(token, "POST", `${project}/tasks`, { title }), 201);
  const comment = (token: Token, body: string) =>
    ok(call(token, "POST", `/tasks/${made.task}/comments`, { body }), 201);
  const retitle = async (token: Token, title: string) => {
    const { version } = await ok<Doc>(
      call(token, "GET", `/tasks/${made.task}`),
    );
    await ok(call(token, "PATCH", `/tasks/${made.task}`, { version, title }));
  };
  const trash = async (token: Token, title: string) => {
    const { id, version } = await newTask(token, title);
    await ok(
      call(token, "DELETE", `/tasks/${id}`, undefined, {
        "If-Match": `"${version}"`,
      }),
    );
    return id;
  };

  /** Under which names somebody else sees what agents of the member did, everywhere. */
  async function shown(): Promise<Record<string, string[]>> {
    const read = async <T>(path: string, pick: (it: T) => Acted | Acted[]) => {
      const { data } = await ok<Listed<T>>(call("colleague", "GET", path));
      return data.flatMap(pick);
    };
    const { claim } = await ok<{ claim: { claimant: Acted } | null }>(
      call("colleague", "GET", `/tasks/${made.claimed}`),
    );
    const seen: Record<string, Acted[]> = {
      comments: await read<{ author: Acted }>(
        `/tasks/${made.task}/comments`,
        ({ author }) => author,
      ),
      history: await read<{ actor: Acted }>(
        `/tasks/${made.task}/history`,
        (it) => it.actor,
      ),
      taskVersions: await read<{ author: Acted; actors: Acted[] }>(
        `/tasks/${made.task}/versions`,
        ({ author, actors }) => [author, ...actors],
      ),
      pageVersions: await read<{ actors: Acted[] }>(
        `/pages/${made.page}/versions?fields=number,actors`,
        ({ actors }) => actors,
      ),
      trash: await read<{ id: string; deletedBy: Acted }>(
        `${project}/trash/tasks`,
        ({ deletedBy }) => deletedBy,
      ),
      baseHistory: await read<{ actor: Acted }>(
        `/bases/${team.base}/history`,
        (it) => it.actor,
      ),
      claim: [claim?.claimant ?? null],
    };
    const names = Object.entries(seen).map(([where, actors]) => [
      where,
      [
        ...new Set(
          actors.flatMap((it) => (it?.type === "agent" ? [it.tokenName!] : [])),
        ),
      ],
    ]);
    return {
      ...Object.fromEntries(names),
      live: sql(
        `SELECT string_agg(DISTINCT token_name, ',') FROM app.live_agent_changes('${made.page}', 0, 1000)`,
      ).split(","),
    };
  }
  const PLACES = [
    ...["comments", "history", "taskVersions", "pageVersions", "trash"],
    ...["baseHistory", "claim", "live"],
  ];
  const everywhere = (name: string) =>
    Object.fromEntries(PLACES.map((where) => [where, [name]]));

  const deletions = async (filter: {
    tokenIds?: string[];
    search?: string;
  }) => {
    const page = await listAuditLines(actor("owner"), ws.own, {
      ...{ actions: ["deleted"], limit: 100, after: null, ...filter },
    });
    if (page.status !== "ok") throw new Error(page.status);
    return page.items.map((it) => it.actor.token?.name).sort();
  };

  it("names it after its token was replaced, as one and the same", async () => {
    agentId = (await newAgent("member", "Martina", "Redaktion")).id;
    first = await newToken("member", "Laptop", agentId);
    table = (
      await ok(
        call("member", "POST", `/bases/${team.base}/tables`, { name: "Waren" }),
        201,
      )
    ).id;
    field = (
      await ok<Listed<Doc>>(
        call("member", "GET", `/bases/${team.base}/tables/${table}/fields`),
      )
    ).data[0]!.id;

    made.task = (await newTask(first, "Eins")).id;
    await retitle(first, "Zwei");
    await comment(first, "vom ersten");
    made.trashed = await trash(first, "Weg damit");
    const page = await ok<Doc & { revision: number }>(
      call(first, "POST", `${project}/pages`, newPage("Seite", "Anfang\n")),
      201,
    );
    made.page = page.id;
    const write = (token: Token, revision: number, content: string) =>
      ok<{ revision: number }>(
        call(token, "PUT", `/pages/${made.page}/content`, content, {
          "Content-Type": "text/markdown",
          "If-Match": `"${revision}"`,
        }),
      );
    const written = await write(first, page.revision, "Anfang\n\nMitte\n");
    const add = (token: Token, value: string) =>
      ok(call(token, "POST", entries(), { values: { [field]: value } }), 201);
    await add(first, "Schrauben");

    second = await newToken("member", "Server", agentId);
    expect(await revokeApiToken(as("member"), first.id)).toEqual({
      status: "revoked",
    });
    expect(await status(call(first, "GET", "/me"))).toBe(401);
    expect((await me(second)).agent!.id).toBe(agentId);

    await retitle(second, "Drei");
    await comment(second, "vom zweiten");
    await write(second, written.revision, "Anfang\n\nMitte\n\nEnde\n");
    await add(second, "Muttern");
    made.claimed = (await newTask(second, "Übernommen")).id;
    await ok(call(second, "POST", `/tasks/${made.claimed}/claim`, {}), 201);

    // A version that both tokens had a part in names the agent once.
    const latest = `(SELECT max(number) FROM app.page_version_actor WHERE page_id = '${made.page}')`;
    sql(`INSERT INTO app.page_version_actor (page_id, workspace_id, number, position, account_id, token_id, token_name)
SELECT page_id, workspace_id, number, position + 1, account_id, '${first.id}', token_name
  FROM app.page_version_actor WHERE page_id = '${made.page}' AND number = ${latest}`);
    const { data: versions } = await ok<
      Listed<{ number: number; actors: Acted[] }>
    >(
      call(
        "colleague",
        "GET",
        `/pages/${made.page}/versions?fields=number,actors`,
      ),
    );
    const both = Number(sql(latest.slice(1, -1)));
    expect(versions.find((it) => it.number === both)!.actors).toMatchObject([
      { type: "agent", tokenName: "Martina" },
    ]);

    expect(await shown()).toEqual(everywhere("Martina"));
  });

  it("is found by the agent in the history of a base, whichever token it was", async () => {
    const choices = await getBaseHistoryChoices(actor("colleague"), team.base);
    if (choices.status !== "ok") throw new Error(choices.status);
    const name = "Martina für Konto member";
    const [choice, ...others] = choices.agents.filter((it) => it.name === name);
    expect(others).toEqual([]);
    expect([first.id, second.id]).toContain(choice!.id);
    for (const { id } of [first, second]) {
      const { data } = await ok<Listed<{ actor: { tokenId: string } }>>(
        call("colleague", "GET", `/bases/${team.base}/history?token=${id}`),
      );
      expect(new Set(data.map((it) => it.actor.tokenId))).toEqual(
        new Set([first.id, second.id]),
      );
    }
  });

  it("names it as it is called now, but in the audit log as it was then", async () => {
    const versions = () =>
      sql(
        `SELECT string_agg(version::text, ',' ORDER BY id) FROM app.task_comment WHERE task_id = '${made.task}'`,
      );
    const before = versions();
    expect(
      await changeAgent(as("member"), agentId, { name: "Berta" }),
    ).toMatchObject({
      status: "changed",
      agent: { name: "Berta", description: "Redaktion" },
    });
    expect((await me(second)).agent!.name).toBe("Berta");
    expect(await shown()).toEqual(everywhere("Berta"));
    expect(versions()).toBe(before);
    await trash(second, "Auch weg");
    const both = ["Berta", "Martina"];
    expect(await deletions({ tokenIds: [second.id] })).toEqual(both);
    expect(await deletions({ tokenIds: [first.id] })).toEqual(both);
    expect(await deletions({ search: "martina" })).toEqual(["Martina"]);
    expect(await deletions({ search: "berta" })).toEqual(both);
    const choices = await getAuditFilterChoices(actor("owner"), ws.own);
    if (choices.status !== "ok") throw new Error(choices.status);
    expect(
      choices.tokens.filter((it) => /Berta|Martina/.test(it.name)),
    ).toMatchObject([{ name: "Berta", account: "Konto member" }]);
  });

  it("names it after its deletion, which ends its tokens and its claims", async () => {
    expect(await deleteAgent(as("member"), agentId)).toEqual({
      status: "deleted",
    });
    expect(await status(call(second, "GET", "/me"))).toBe(401);
    expect(await shown()).toEqual({ ...everywhere("Berta"), claim: [] });
    expect(await deletions({ tokenIds: [second.id] })).toEqual([
      ...["Berta", "Martina"],
    ]);
    expect(
      await createApiToken(as("member"), tokenInput("Neu", agentId)),
    ).toEqual({ status: "agent_not_found" });
    // The other agent of the account goes on.
    expect((await me("member")).agent!.name).toBe("privat");
  });
});

describe("the end of an account", () => {
  it("takes the names of its agents, in the audit log as well", async () => {
    const agent = await newAgent("colleague", "Persönlich", "Geheim");
    const token = await newToken("colleague", "Mein Laptop", agent.id);
    const { id, version } = await ok<Doc>(
      call(token, "POST", `/projects/${team.project}/tasks`, { title: "T" }),
      201,
    );
    await ok(
      call(token, "DELETE", `/tasks/${id}`, undefined, {
        "If-Match": `"${version}"`,
      }),
    );
    const logged = () =>
      sql(
        `SELECT string_agg(DISTINCT token_name, ',') FROM app.audit_entry WHERE token_id = '${token.id}'`,
      );
    expect(logged()).toBe("Persönlich");
    expect(await deleteAccount(as("instance"), ids.colleague)).toMatchObject({
      status: "deleted",
    });
    expect(logged()).toBe("Gelöschtes Token");
    expect(
      sql(
        `SELECT string_agg(DISTINCT concat_ws('|', a.name, a.description, a.deleted_at IS NOT NULL, t.name, t.label), ',')
           FROM app.agent a LEFT JOIN app.api_token t ON t.agent_id = a.id AND t.revoked_at IS NOT NULL
          WHERE a.user_id = '${ids.colleague}' AND t.id IS NOT NULL`,
      ),
    ).toBe("Gelöschtes Token||t|Gelöschtes Token|Gelöschtes Token");
    expect(
      sql(
        `SELECT count(*) FROM app.agent WHERE user_id = '${ids.colleague}' AND (name <> 'Gelöschtes Token' OR deleted_at IS NULL)`,
      ),
    ).toBe("0");
  });
});

describe("the migration", () => {
  const database = `agents_${randomUUID().slice(0, 8)}`;
  const directory = join(process.cwd(), "db/migrations");
  const versionOf = (file: string) => Number(/^V(\d+)__/.exec(file)![1]);
  const migration = readdirSync(directory).find((it) =>
    it.endsWith("__agents.sql"),
  )!;
  const run = (user: string, script: string, name = database) =>
    compose(
      [
        ...["exec", "-T", "db", "sh", "-c"],
        `${user === "postgres" ? "" : 'PGPASSWORD="$MIGRATOR_PASSWORD" '}psql -h 127.0.0.1 -U ${user} -d ${name} -v ON_ERROR_STOP=1 -tAq -f -`,
      ],
      { input: script },
    ).trim();
  const asSuperuser = (script: string, name?: string) =>
    run("postgres", script, name);
  const migrate = (files: string[]) =>
    run(
      "buketz_migrator",
      files
        .map((it) => `BEGIN;\n${readFileSync(join(directory, it), "utf8")}`)
        .join("\nCOMMIT;\n") + "\nCOMMIT;",
    );
  afterAll(() => {
    asSuperuser(`DROP DATABASE IF EXISTS ${database};`, "postgres");
  });

  it("gives every token an agent with its name, an active one first", () => {
    asSuperuser(
      `CREATE DATABASE ${database} OWNER buketz_migrator;`,
      "postgres",
    );
    asSuperuser("ALTER SCHEMA public OWNER TO buketz_migrator;");
    migrate(
      readdirSync(directory)
        .filter((it) => versionOf(it) < versionOf(migration))
        .sort((a, b) => versionOf(a) - versionOf(b)),
    );
    const account = {
      anna: randomUUID(),
      ben: randomUUID(),
      gone: randomUUID(),
    };
    const workspace = randomUUID();
    const project = randomUUID();
    const task = randomUUID();
    const old = randomUUID();
    const long = "L".repeat(60);
    let day = 0;
    const row = (
      who: keyof typeof account,
      name: string,
      isRevoked = false,
      id: string = randomUUID(),
    ) =>
      `('${id}', '${account[who]}', '${name}', '${id}', 'x', timestamptz '2026-01-01' + ${day++} * interval '1 day', ${isRevoked ? "now()" : "NULL"})`;
    asSuperuser(`INSERT INTO app.auth_user (id, name, email, email_verified) VALUES
  ('${account.anna}', 'Anna', '${account.anna}@qatlas-one.test', true), ('${account.ben}', 'Ben', '${account.ben}@qatlas-one.test', true), ('${account.gone}', 'Weg', '${account.gone}@qatlas-one.test', true);
INSERT INTO app.api_token (id, user_id, name, token_hash, prefix, created_at, revoked_at) VALUES
  ${[
    row("anna", "Nachtlauf", true, old),
    row("anna", "nachtlauf"),
    row("anna", "Nachtlauf (2)"),
    row("anna", "Nachtlauf"),
    row("anna", long),
    row("anna", long),
    row("ben", "Nachtlauf"),
    row("gone", "Gelöschtes Token", true),
    row("gone", "Gelöschtes Token", true),
  ].join(",\n  ")};
UPDATE app.auth_user SET locked_at = now(), deleted_at = now() WHERE id = '${account.gone}';
INSERT INTO app.workspace (id, name) VALUES ('${workspace}', 'W');
INSERT INTO app.workspace_member (workspace_id, user_id, role_id) VALUES ('${workspace}', '${account.anna}', ${role("owner")});
INSERT INTO app.project (id, workspace_id, name) VALUES ('${project}', '${workspace}', 'P');
BEGIN;
INSERT INTO app.task (id, workspace_id, title, status_id)
  SELECT '${task}', '${workspace}', 'T', (SELECT id FROM app.task_status WHERE workspace_id = '${workspace}' LIMIT 1);
INSERT INTO app.task_project (task_id, project_id, workspace_id) VALUES ('${task}', '${project}', '${workspace}');
COMMIT;
BEGIN;
SELECT set_config('buketz.acting_account', '${account.anna}', true), set_config('buketz.acting_token', '${old}', true);
INSERT INTO app.task_comment (task_id, workspace_id, body) VALUES ('${task}', '${workspace}', 'als Agent');
UPDATE app.task SET deleted_at = now() WHERE id = '${task}';
COMMIT;`);
    migrate([migration]);

    const agents = (who: keyof typeof account) =>
      asSuperuser(`SELECT concat_ws('|', a.name, t.name, t.label, t.revoked_at IS NULL, a.deleted_at IS NULL, a.created_at = t.created_at)
  FROM app.agent a JOIN app.api_token t ON t.agent_id = a.id WHERE a.user_id = '${account[who]}' ORDER BY t.created_at;`).split(
        "\n",
      );
    const short = `${"L".repeat(56)} (2)`;
    expect(agents("anna")).toEqual([
      expect.stringMatching(/^(Nachtlauf \([34]\))\|\1\|Nachtlauf\|f\|t\|t$/),
      "nachtlauf|nachtlauf|nachtlauf|t|t|t",
      "Nachtlauf (2)|Nachtlauf (2)|Nachtlauf (2)|t|t|t",
      expect.stringMatching(/^(Nachtlauf \([34]\))\|\1\|Nachtlauf\|t\|t\|t$/),
      `${long}|${long}|${long}|t|t|t`,
      `${short}|${short}|${long}|t|t|t`,
    ]);
    expect(agents("ben")).toEqual(["Nachtlauf|Nachtlauf|Nachtlauf|t|t|t"]);
    expect(agents("gone")).toEqual(
      Array(2).fill("Gelöschtes Token|Gelöschtes Token|Gelöschtes Token|f|f|t"),
    );
    // The entries name the agent, the audit log what the token was called.
    expect(
      asSuperuser(`SELECT concat_ws('|', c.token_name = t.name, k.deleted_token_name = t.name,
         (SELECT string_agg(DISTINCT e.token_name, ',') FROM app.audit_entry e WHERE e.token_id = t.id))
  FROM app.api_token t JOIN app.task_comment c ON c.created_by_token = t.id JOIN app.task k ON k.deleted_by_token = t.id
 WHERE t.id = '${old}';`),
    ).toBe("t|t|Nachtlauf");
  }, 240_000);
});

it("tokens of before go on, each with an agent of its own", async () => {
  expect(tokens.member.token).toMatch(/^bkt_/);
  expect(await me("member")).toMatchObject({
    token: { name: "privat" },
    agent: { name: "privat", description: "" },
  });
});
