import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  deleteAccount,
  listAccounts,
  lockAccount,
  unlockAccount,
} from "@/lib/accounts/administration";
import {
  listAddableAgents,
  listProjectAgents,
  setProjectAgent,
} from "@/lib/agents/places";
import {
  changeWorkspaceAgent,
  createWorkspaceAgent,
  deleteWorkspaceAgent,
  listWorkspaceAgents,
} from "@/lib/agents/workspace";
import {
  changeAgentToken,
  createAgentToken,
  listAgentTokens,
  revokeAgentToken,
  type AgentTokenInput,
} from "@/lib/agents/workspace-tokens";
import { listAccessPeople, listAccessPlaces } from "@/lib/access";
import { listAgentsForExport } from "@/lib/agents/export";
import { listMemberAgents } from "@/lib/agents/members";
import type { TokenExpiry } from "@/lib/tokens/expiry";
import { listAuditContents, listAuditLines } from "@/lib/audit";
import type { Actor } from "@/lib/auth/actor";
import type { TokenLevel } from "@/lib/tokens/levels";
import { addGroupMember } from "@/lib/groups";
import { getInstructions, saveInstructions } from "@/lib/instructions";
import { listNotifications } from "@/lib/notifications";
import {
  addPlaceMember,
  changePlaceMemberRole,
  removePlaceMember,
} from "@/lib/places";
import {
  checkPeople,
  findPeople,
  findWorkspacePeople,
  type PeopleScope,
} from "@/lib/people";
import { changeProject } from "@/lib/projects";
import {
  changeTask,
  createTask,
  getTask,
  listHistory,
  listViewAgents,
  type Task,
} from "@/lib/tasks";
import {
  changeMemberRole,
  listMembers,
  removeMember,
} from "@/lib/workspaces/members";
import {
  acting,
  actor,
  admin,
  as,
  call,
  ids,
  ok,
  openSessions,
  role,
  roleId,
  setRole,
  setUp,
  sql,
  status,
  team,
  tearDown,
  ws,
  type Name,
} from "./persoenlicher-bereich-daten";
import { psqlSession } from "./stack";

// Agents of a workspace: that they are no person to anything, what they reach, whom they obey, and that nobody gets more
// rights through one. The operations run against the runtime role through psql-db.ts, a token over the API.
vi.mock("@/lib/db", async () => import("./psql-db"));
vi.mock("@/lib/auth/access", async () => {
  const { hasWorkspacePermission } = await import("@/lib/permissions");
  const sessionOf = (headers: Headers) => ({
    user: { id: headers.get("x-account")! },
    session: { id: headers.get("x-account")! },
  });
  return {
    checkInstanceAdmin: (headers: Headers) => ({
      ok: true,
      session: sessionOf(headers),
    }),
    getSessionFor: sessionOf,
    checkWorkspacePermission: async (
      headers: Headers,
      workspaceId: string,
      permission: "members.manage",
    ) =>
      (await hasWorkspacePermission(
        { accountId: headers.get("x-account")! },
        workspaceId,
        permission,
      ))
        ? { ok: true, session: sessionOf(headers) }
        : { ok: false, reason: "forbidden" },
  };
});
vi.mock("@/lib/auth/server", () => ({
  unusablePasswordHash: vi.fn(() => "unusable"),
  sendPasswordResetByAdmin: vi.fn(),
}));

const inEveryArea = (level: TokenLevel) => ({
  projects: level,
  knowledge: level,
  bases: level,
});
const EVERYTHING: AgentTokenInput = {
  name: "Server",
  levels: inEveryArea("manage"),
  rights: { delete: true, export: true, import: true },
  placeIds: null,
};
type Place = readonly ["project" | "teamspace" | "base", string];
/** The three places of the team, each with its kind. */
const PLACES: readonly [Place, Place, Place] = [
  ["project", team.project],
  ["teamspace", team.teamspace],
  ["base", team.base],
];

type Agent = { id: string; account: string };
async function newAgent(responsible: Name = "colleague"): Promise<Agent> {
  const made = await createWorkspaceAgent(as("owner"), ws.own, {
    name: `Agent ${randomUUID().slice(0, 8)}`,
    responsibleId: ids[responsible],
  });
  if (made.status !== "created") throw new Error(made.status);
  return {
    id: made.id,
    account: sql(`SELECT user_id FROM app.agent WHERE id = '${made.id}'`),
  };
}
type Token = { tokenId: string; token: string; actor: Actor };
async function newToken(
  agent: Agent,
  who: Name = "owner",
  more: Partial<AgentTokenInput> = {},
): Promise<Token> {
  const made = await createAgentToken(as(who), ws.own, agent.id, {
    ...EVERYTHING,
    ...more,
  });
  if (made.status !== "created") throw new Error(made.status);
  const tokenId = made.summary.id;
  return {
    ...{ tokenId, token: made.token },
    actor: { accountId: agent.account, tokenId },
  };
}
/** The member manages the places of the team in these tests. */
const give = (agent: Agent, key: string, [kind, place]: Place = PLACES[0]) =>
  addPlaceMember(kind, actor("member"), place, {
    userId: agent.account,
    roleId: roleId(key),
  });
const change = (agent: Agent, key: string, [kind, place]: Place = PLACES[0]) =>
  changePlaceMemberRole(
    kind,
    actor("member"),
    place,
    agent.account,
    roleId(key),
  );
/** What the token names, by the kind of the place. */
const reach = (token: Token) =>
  sql(
    `SELECT string_agg(pl.kind, ' ' ORDER BY pl.kind) FROM app.api_token t JOIN app.place pl ON pl.id = ANY (t.project_ids) WHERE t.id = '${token.tokenId}'`,
  );
const newTask = async (): Promise<Task> => {
  const made = await createTask(actor("member"), team.project, {
    title: "Aufgabe",
  });
  if (made.status !== "created") throw new Error(JSON.stringify(made));
  return made.task;
};
const read = async (id: string) => (await getTask(actor("member"), id)) as Task;
const enter = async (who: Actor, id: string, agent: string | null) =>
  changeTask(who, id, { version: (await read(id)).version, agent });

beforeAll(() => {
  setUp();
  const people = [ids.owner, ids.admin].map((id) => `'${id}'`).join(",");
  admin(`UPDATE app.auth_user SET two_factor_enabled = true WHERE id IN (${people});
INSERT INTO app.auth_two_factor (secret, backup_codes, user_id, verified)
  SELECT 's', 'b', id, true FROM app.auth_user WHERE id IN (${people});`);
  // Afterwards, because the second factor ends those before.
  openSessions();
  for (const [, place] of PLACES) setRole("member", "project_manager", place);
});
afterAll(tearDown);

describe("an agent of the workspace is no person", () => {
  it("and nobody can sign in as it, whoever writes", async () => {
    const { account } = await newAgent();
    expect(
      sql(
        `SELECT email = 'agent:' || id AND NOT email_verified FROM app.auth_user WHERE id = '${account}'`,
      ),
    ).toBe("t");
    // As the owner of the tables, so that nothing but the rule is in the way.
    for (const [statement, said] of [
      [
        `INSERT INTO app.auth_session (expires_at, token, updated_at, user_id) VALUES (now(), '${account}', now(), '${account}')`,
        /an agent is no person/,
      ],
      [
        `INSERT INTO app.auth_account (account_id, provider_id, user_id, updated_at, password) VALUES ('${account}', 'credential', '${account}', now(), 'x')`,
        /an agent is no person/,
      ],
      [
        `INSERT INTO app.auth_two_factor (secret, backup_codes, user_id) VALUES ('s', 'b', '${account}')`,
        /an agent is no person/,
      ],
      [
        `INSERT INTO app.auth_verification (identifier, value, expires_at) VALUES ('reset-password:${account}', '${account}', now())`,
        /an agent is no person/,
      ],
      [
        `INSERT INTO app.instance_admin (user_id) VALUES ('${account}')`,
        /an agent is no person/,
      ],
      [
        `INSERT INTO app.invitation (email, token_hash, expires_at) VALUES ('agent:${account}', '${account}', now())`,
        /invitation_person_check/,
      ],
      [
        `UPDATE app.auth_user SET email = '${account}@qatlas-one.test' WHERE id = '${account}'`,
        /auth_user_agent_check/,
      ],
      [
        `UPDATE app.auth_user SET is_agent = false, email = '${account}@qatlas-one.test' WHERE id = '${account}'`,
        /not changed like this/,
      ],
      [
        `INSERT INTO app.personal (id, workspace_id, owner_id) VALUES (gen_random_uuid(), '${ws.own}', '${account}')`,
        /an agent is no person/,
      ],
      [
        `INSERT INTO app.push_device (account_id) VALUES ('${account}')`,
        /an agent is no person/,
      ],
    ] as const) {
      expect(psqlSession("postgres", `${statement};`), statement).toMatch(said);
    }
  });

  it("and has no right in the workspace, in no other one and in no group", async () => {
    const agent = await newAgent();
    const { account } = agent;
    for (const [workspace, key] of [
      [ws.own, "admin"],
      [ws.own, "member"],
      [ws.own, "owner"],
      [ws.other, "guest"],
    ] as const) {
      expect(
        psqlSession(
          "postgres",
          `INSERT INTO app.workspace_member (workspace_id, user_id, role_id) VALUES ('${workspace}', '${account}', ${role(key)})
             ON CONFLICT (workspace_id, user_id) DO UPDATE SET role_id = excluded.role_id;`,
        ),
        key,
      ).toMatch(/an agent is a guest of its own workspace alone/);
    }
    const list = await listMembers(as("owner"), ws.own);
    if (list.status !== "ok") throw new Error(list.status);
    expect(list.members.map(({ userId }) => userId)).not.toContain(account);
    expect(
      await changeMemberRole(as("owner"), ws.own, account, roleId("admin")),
    ).toEqual({ status: "unknown_member" });
    expect(await removeMember(as("owner"), ws.own, account)).toEqual({
      status: "unknown_member",
    });
    expect(
      acting(
        "owner",
        `DELETE FROM app.workspace_member WHERE user_id = '${account}';`,
      ),
    ).toMatch(/goes with the agent/);
    const group = randomUUID();
    sql(
      `INSERT INTO app.account_group (id, workspace_id, name) VALUES ('${group}', '${ws.own}', '${group}')`,
    );
    expect(
      await addGroupMember(actor("owner"), ws.own, group, account),
    ).toEqual({
      status: "not_workspace_member",
    });
    expect(
      sql(
        `SELECT count(*) FROM app.chat_channel_member WHERE user_id = '${account}'`,
      ),
    ).toBe("0");
  });

  it("and is neither in charge of anything, nor a lead, nor told or offered as a person", async () => {
    const agent = await newAgent();
    await give(agent, "project_editor");
    const task = await newTask();
    expect(
      await changeTask(actor("member"), task.id, {
        version: task.version,
        assignee: agent.account,
      }),
    ).toMatchObject({ status: "invalid", field: "assignee" });
    admin(
      `UPDATE app.task SET assignee_id = '${agent.account}' WHERE id = '${task.id}';`,
    );
    expect((await read(task.id)).assignee).toBeNull();
    const version = Number(
      sql(`SELECT version FROM app.project WHERE id = '${team.project}'`),
    );
    expect(
      await changeProject(actor("member"), team.project, {
        version,
        leadId: agent.account,
      }),
    ).toEqual({ status: "invalid_lead" });
    admin(`INSERT INTO app.watch (account_id, task_id, state) VALUES ('${agent.account}', '${task.id}', 'watching');
INSERT INTO app.notification (account_id, event, events, task_id) VALUES ('${agent.account}', 'comment', '{comment}', '${task.id}');`);
    expect(
      sql(
        `SELECT (SELECT count(*) FROM app.watch WHERE account_id = '${agent.account}') + (SELECT count(*) FROM app.notification WHERE account_id = '${agent.account}')`,
      ),
    ).toBe("0");
    expect(
      acting(
        "member",
        `SELECT count(*) FROM app.accounts_with_permission('${team.project}', 'project.view') a WHERE a = '${agent.account}';`,
      ),
    ).toBe("0");
  });

  it("and nobody is left alone with a place by it", async () => {
    const agent = await newAgent();
    await give(agent, "project_manager");
    expect(
      await removePlaceMember(
        "project",
        actor("member"),
        team.project,
        ids.member,
      ),
    ).toEqual({ status: "last_manager" });
    expect(
      await removePlaceMember(
        "project",
        actor("member"),
        team.project,
        agent.account,
      ),
    ).toEqual({ status: "removed" });
  });

  it("and the instance neither knows nor changes it", async () => {
    const { account } = await newAgent();
    const name = sql(`SELECT name FROM app.auth_user WHERE id = '${account}'`);
    expect(
      await listAccounts(as("instance"), {
        search: name,
        limit: 10,
        after: null,
      }),
    ).toMatchObject({ status: "ok", items: [] });
    for (const act of [lockAccount, unlockAccount, deleteAccount]) {
      expect(await act(as("instance"), account)).toEqual({
        status: "not_found",
      });
    }
    expect(
      psqlSession(
        "postgres",
        `UPDATE app.auth_user SET locked_at = now() WHERE id = '${account}';`,
      ),
    ).toMatch(/locked with its agent/);
  });
});

describe("managing the agents of a workspace", () => {
  it("is for who manages its members, with a second factor", async () => {
    const wish = { name: `Nur ${randomUUID()}`, responsibleId: ids.colleague };
    for (const who of ["member", "guest", "outsider", "instance"] as const) {
      expect(await createWorkspaceAgent(as(who), ws.own, wish), who).toEqual({
        status: "forbidden",
      });
    }
    // The database asks for it as well.
    admin(
      `UPDATE app.auth_user SET two_factor_enabled = false WHERE id = '${ids.admin}';`,
    );
    expect(await createWorkspaceAgent(as("admin"), ws.own, wish)).toEqual({
      status: "forbidden",
    });
    admin(
      `UPDATE app.auth_user SET two_factor_enabled = true WHERE id = '${ids.admin}';`,
    );
    // That ends the sessions of the account.
    admin(`INSERT INTO app.auth_session (id, expires_at, token, updated_at, user_id)
  VALUES ('${ids.admin}', now() + interval '1 hour', '${ids.admin}', now(), '${ids.admin}') ON CONFLICT DO NOTHING;`);
    expect(await createWorkspaceAgent(as("admin"), ws.own, wish)).toMatchObject(
      { status: "created" },
    );
    expect(
      await createWorkspaceAgent(as("admin"), ws.own, {
        ...wish,
        name: wish.name.toUpperCase(),
      }),
    ).toEqual({ status: "name_taken" });
    expect(
      await createWorkspaceAgent(as("admin"), ws.own, {
        ...wish,
        responsibleId: ids.outsider,
      }),
    ).toEqual({ status: "unknown_person" });
    expect(
      acting(
        "owner",
        `SELECT set_config('buketz.acting_token', '${randomUUID()}', true) \\g /dev/null
SELECT app.create_workspace_agent('${ws.own}', 'Token', '', '${ids.friend}') ->> 'status';`,
      ),
    ).toBe("forbidden");
  });

  it("shows its places, a hidden one only as a number, and renames it everywhere", async () => {
    const agent = await newAgent();
    await give(agent, "project_editor");
    admin(
      `DELETE FROM app.place_member WHERE place_id = '${team.base}' AND user_id = '${ids.admin}';`,
    );
    await give(agent, "project_viewer", PLACES[2]);
    const list = await listWorkspaceAgents(as("admin"), ws.own);
    if (list.status !== "ok") throw new Error(list.status);
    expect(list.agents.find(({ id }) => id === agent.id)).toMatchObject({
      accountId: agent.account,
      responsible: { id: ids.colleague },
      places: [{ id: team.project, kind: "project" }],
      hiddenPlaces: 1,
    });
    const token = await newToken(agent);
    const name = `Martina ${randomUUID()}`.slice(0, 40);
    expect(
      await changeWorkspaceAgent(as("admin"), ws.own, agent.id, { name }),
    ).toEqual({ status: "changed" });
    expect(
      sql(
        `SELECT u.name || '|' || t.name FROM app.auth_user u JOIN app.api_token t ON t.user_id = u.id WHERE t.id = '${token.tokenId}'`,
      ),
    ).toBe(`${name}|${name}`);
    // No agent of another workspace.
    expect(
      await changeWorkspaceAgent(as("outsider"), ws.other, agent.id, { name }),
    ).toEqual({ status: "not_found" });
    admin(`INSERT INTO app.place_member (place_id, workspace_id, kind, user_id, role_id)
  VALUES ('${team.base}', '${ws.own}', 'base', '${ids.admin}', ${role("project_viewer")});`);
  });

  it("ends the roles, the tokens and what it is entered for, and keeps its name in the history", async () => {
    const agent = await newAgent();
    await give(agent, "project_editor");
    await setProjectAgent(actor("member"), team.project, agent.id, true);
    const token = await newToken(agent);
    const task = await newTask();
    expect((await enter(actor("colleague"), task.id, agent.id)).status).toBe(
      "changed",
    );
    const named = await changeTask(token.actor, task.id, {
      version: (await read(task.id)).version,
      title: "Vom Agent",
    });
    expect(named.status).toBe("changed");
    expect(await status(call(token, "GET", `/tasks/${task.id}`))).toBe(200);
    expect(await deleteWorkspaceAgent(as("admin"), ws.own, agent.id)).toEqual({
      status: "deleted",
    });
    expect(await status(call(token, "GET", `/tasks/${task.id}`))).toBe(401);
    expect((await read(task.id)).agent).toBeNull();
    expect(
      sql(
        `SELECT (SELECT count(*) FROM app.place_member WHERE user_id = '${agent.account}') + (SELECT count(*) FROM app.workspace_member WHERE user_id = '${agent.account}') + (SELECT count(*) FROM app.project_agent WHERE agent_id = '${agent.id}')`,
      ),
    ).toBe("0");
    const history = await listHistory(actor("member"), task.id, {
      limit: 50,
      after: null,
      descending: true,
    });
    expect(JSON.stringify(history)).toContain(
      sql(`SELECT name FROM app.auth_user WHERE id = '${agent.account}'`),
    );
    expect(await deleteWorkspaceAgent(as("admin"), ws.own, agent.id)).toEqual({
      status: "not_found",
    });
  });
});

describe("what an agent reaches", () => {
  it("is exactly where it has a role, over the API as well", async () => {
    const agent = await newAgent();
    const token = await newToken(agent);
    const seen = async () =>
      Promise.all(
        PLACES.map(([kind, id]) =>
          status(call(token, "GET", `/${kind}s/${id}`)),
        ),
      );
    expect(await seen()).toEqual([404, 404, 404]);
    await give(agent, "project_editor");
    expect(await seen()).toEqual([200, 404, 404]);
    await give(agent, "project_viewer", PLACES[1]);
    expect(await seen()).toEqual([200, 200, 404]);
    await removePlaceMember(
      "project",
      actor("member"),
      team.project,
      agent.account,
    );
    expect(await seen()).toEqual([404, 200, 404]);
    expect(
      await status(call(token, "GET", `/workspaces/${ws.own}/personal-area`)),
    ).not.toBe(200);
    expect(
      sql(
        `SELECT count(*) FROM app.personal WHERE owner_id = '${agent.account}'`,
      ),
    ).toBe("0");
  });

  it("is what a person with the same role may do", async () => {
    const agent = await newAgent();
    const rights = (account: string) =>
      sql(`SELECT string_agg(p.permission || ' ' || pl.kind, ', ' ORDER BY p.permission, pl.kind)
  FROM (SELECT DISTINCT permission FROM app.role_permission) p
 CROSS JOIN LATERAL app.account_places('${account}', p.permission) a
  JOIN app.place pl ON pl.id = a.place_id AND pl.id IN ('${team.project}', '${team.teamspace}', '${team.base}')`);
    for (const place of PLACES) await give(agent, "project_viewer", place);
    for (const key of [
      "project_viewer",
      "project_commenter",
      "project_editor",
      "project_manager",
    ]) {
      for (const place of PLACES) {
        await change(agent, key, place);
        setRole("colleague", key, place[1]);
      }
      expect(rights(agent.account), key).toBe(rights(ids.colleague));
    }
    for (const [, place] of PLACES) {
      setRole("colleague", "project_editor", place);
    }
  });

  it("is never given by who may not give it, nor by a token, nor in a personal area", async () => {
    const agent = await newAgent();
    const wish = {
      userId: agent.account,
      roleId: roleId("project_viewer"),
    };
    // Manages the agent but nothing in the project.
    expect(
      await addPlaceMember("project", actor("admin"), team.project, wish),
    ).toEqual({ status: "forbidden" });
    expect(await listAddableAgents("project", actor("admin"), team.project))
      // The same for the list to choose from.
      .toEqual({ status: "forbidden" });
    expect(
      await listAddableAgents("project", actor("member"), team.project),
    ).toMatchObject({
      status: "ok",
      agents: expect.arrayContaining([
        expect.objectContaining({ accountId: agent.account }),
      ]),
    });
    const tokenId = sql(
      `SELECT id FROM app.api_token WHERE user_id = '${ids.member}' LIMIT 1`,
    );
    expect(
      await addPlaceMember(
        "project",
        { ...actor("member"), tokenId },
        team.project,
        wish,
      ),
    ).toEqual({ status: "forbidden" });
    const { id: area } = await ok(
      call("member", "PUT", `/workspaces/${ws.own}/personal-area`),
    );
    expect(
      await addPlaceMember("personal", actor("member"), area, wish),
    ).toEqual({ status: "not_workspace_member" });
    expect(
      psqlSession(
        "postgres",
        `INSERT INTO app.place_member (place_id, workspace_id, kind, user_id, role_id) VALUES ('${area}', '${ws.own}', 'personal', '${agent.account}', ${role("project_viewer")});`,
      ),
    ).toMatch(/an agent reaches no personal area/);
  });
});

describe("the token of an agent opens nothing to who creates it", () => {
  // The admin manages the agents and is a viewer in the places of the team, the owner has every right there.
  it("where they have less than the agent, neither before nor after it gets its role", async () => {
    const agent = await newAgent();
    const [early, owned] = [
      await newToken(agent, "admin"),
      await newToken(agent, "owner"),
    ];
    await give(agent, "project_editor");
    await give(agent, "project_viewer", PLACES[1]);
    expect([reach(early), reach(owned)]).toEqual([
      "teamspace",
      "project teamspace",
    ]);
    expect(await status(call(early, "GET", `/projects/${team.project}`))).toBe(
      404,
    );
    const late = await newToken(agent, "admin");
    expect(reach(late)).toBe("teamspace");
    expect(
      await createAgentToken(as("admin"), ws.own, agent.id, {
        ...EVERYTHING,
        placeIds: [team.project],
      }),
    ).toEqual({ status: "beyond_rights" });
    expect(await listAgentTokens(as("admin"), ws.own, agent.id)).toMatchObject({
      tokens: expect.arrayContaining([
        expect.objectContaining({ id: late.tokenId, unreachedPlaces: 1 }),
      ]),
    });
  });

  it("nor when somebody with the rights extends it, because its secret is known already", async () => {
    const agent = await newAgent();
    await give(agent, "project_editor");
    const token = await newToken(agent, "admin");
    const wish = { ...EVERYTHING, placeIds: [team.project], version: 1 };
    for (const who of ["admin", "owner"] as const) {
      expect(
        await changeAgentToken(as(who), ws.own, agent.id, token.tokenId, wish),
        who,
      ).toEqual({ status: "beyond_rights" });
      expect(
        acting(
          who,
          `UPDATE app.api_token SET project_ids = '{${team.project}}' WHERE id = '${token.tokenId}';`,
        ),
        who,
      ).toMatch(/more than its creator may do/);
    }
    expect(reach(token)).toBe("");
  });

  it("nor when the role gets stronger, by another one or by more rights in it", async () => {
    const agent = await newAgent();
    await give(agent, "project_viewer");
    const [token, owned] = [
      await newToken(agent, "admin"),
      await newToken(agent, "owner"),
    ];
    expect(reach(token)).toBe("project");
    await change(agent, "project_editor");
    expect([reach(token), reach(owned)]).toEqual(["", "project"]);
    await change(agent, "project_viewer");
    expect(reach(token)).toBe("project");
    const own = randomUUID();
    admin(`INSERT INTO app.role (id, workspace_id, key, name, level) VALUES ('${own}', '${ws.own}', 'custom_${own.slice(0, 8)}', 'Mitarbeit', 'project');
INSERT INTO app.role_permission (role_id, permission) VALUES ('${own}', 'project.view');
UPDATE app.place_member SET role_id = '${own}' WHERE place_id = '${team.project}' AND user_id = '${agent.account}';`);
    expect(reach(token)).toBe("project");
    admin(
      `INSERT INTO app.role_permission (role_id, permission) VALUES ('${own}', 'project.comment');`,
    );
    expect([reach(token), reach(owned)]).toEqual(["", "project"]);
  });

  it("nor when it may write again after its creator lost that right", async () => {
    const agent = await newAgent();
    await give(agent, "project_editor");
    setRole("admin", "project_editor", team.project);
    const reading = { levels: inEveryArea("read") };
    const token = await newToken(agent, "admin", reading);
    expect(reach(token)).toBe("project");
    setRole("admin", "project_viewer", team.project);
    const wish = {
      ...{ ...EVERYTHING, placeIds: [team.project], version: 1 },
      confirmed: ["projects", "knowledge", "bases"].map(
        (area) => `level:${area}:manage`,
      ),
    };
    expect(
      await changeAgentToken(
        as("owner"),
        ws.own,
        agent.id,
        token.tokenId,
        wish,
      ),
    ).toEqual({ status: "beyond_rights" });
    // What it has stays: the agent works on whatever becomes of its creator.
    expect(
      await changeAgentToken(as("owner"), ws.own, agent.id, token.tokenId, {
        ...wish,
        ...reading,
      }),
    ).toMatchObject({ status: "changed" });
    expect(reach(token)).toBe("project");
    // It lasts 90 days. A later end would open the places for longer, an earlier one only takes.
    const until = (expiry: TokenExpiry) =>
      changeAgentToken(as("owner"), ws.own, agent.id, token.tokenId, {
        ...{ ...wish, ...reading, expiry },
        version: Number(
          sql(
            `SELECT version FROM app.api_token WHERE id = '${token.tokenId}'`,
          ),
        ),
      });
    expect(await until("never")).toEqual({ status: "beyond_rights" });
    expect(await until("7d")).toMatchObject({ status: "changed" });
  });

  it("tells who manages the agent before it ends, and is refused afterwards", async () => {
    const agent = await newAgent();
    const token = await newToken(agent, "owner", { expiry: "30d" });
    sql(`SELECT app.tell_token_expiry(now() + interval '25 days')`);
    expect(
      sql(
        `SELECT string_agg(account_id::text, ' ' ORDER BY account_id) FROM app.notification WHERE api_token_id = '${token.tokenId}'`,
      ),
    ).toBe([ids.owner, ids.admin].sort().join(" "));
    const { items } = await listNotifications(actor("owner"), {
      limit: 100,
      after: null,
    });
    expect(
      items.find(({ apiToken }) => apiToken?.id === token.tokenId),
    ).toMatchObject({
      apiToken: { name: "Server", workspaceAgent: { workspaceId: ws.own } },
    });
    expect(await status(call(token, "GET", "/me"))).toBe(200);
    sql(
      `UPDATE app.api_token SET expires_at = now() WHERE id = '${token.tokenId}'`,
    );
    expect(await status(call(token, "GET", "/me"))).toBe(401);
  });

  it("nor when it gets a higher level or another right, which narrowing does not ask for", async () => {
    const agent = await newAgent();
    await give(agent, "project_editor");
    setRole("admin", "project_editor", team.project);
    const token = await newToken(agent, "admin", {
      levels: inEveryArea("edit"),
      rights: { delete: true, export: false, import: false },
    });
    setRole("admin", "project_viewer", team.project);
    const set = (column: string, value: string) =>
      acting(
        "owner",
        `UPDATE app.api_token SET ${column} = ${value} WHERE id = '${token.tokenId}';`,
      );
    expect(set("projects_level", "'manage'")).toMatch(
      /more than its creator may do/,
    );
    expect(set("can_export", "true")).toMatch(/more than its creator may do/);
    expect(set("can_delete", "false")).not.toMatch(/ERROR/);
    expect(set("projects_level", "'comment'")).not.toMatch(/ERROR/);
    expect(reach(token)).toBe("project");
  });

  it("and names neither the workspace nor anybody else as its creator", async () => {
    const agent = await newAgent();
    const insert = (scope: string, creator: string) =>
      acting(
        "admin",
        `INSERT INTO app.api_token (user_id, agent_id, name, token_hash, prefix, workspace_ids, project_ids, excludes_personal, issued_by, follows_agent)
  VALUES ('${agent.account}', '${agent.id}', 'x', '${randomUUID()}', '', ${scope}, true, '${creator}', true);`,
      );
    expect(insert(`'{${ws.own}}', '{}'`, ids.admin)).toMatch(
      /names its places/,
    );
    expect(insert("NULL, NULL", ids.admin)).toMatch(/names its places/);
    expect(insert("'{}', '{}'", ids.owner)).toMatch(/names its places/);
    expect(insert("'{}', '{}'", ids.admin)).not.toMatch(/ERROR/);
    expect(
      acting(
        "member",
        `INSERT INTO app.api_token (user_id, agent_id, name, token_hash, prefix, workspace_ids, project_ids, excludes_personal, issued_by, follows_agent)
  VALUES ('${agent.account}', '${agent.id}', 'x', '${randomUUID()}', '', '{}', '{}', true, '${ids.member}', true);`,
      ),
    ).toMatch(/ERROR/);
  });

  it("ends when it is revoked", async () => {
    const agent = await newAgent();
    await give(agent, "project_viewer");
    const token = await newToken(agent);
    const get = () => status(call(token, "GET", `/projects/${team.project}`));
    expect(await get()).toBe(200);
    expect(
      await revokeAgentToken(as("admin"), ws.own, agent.id, token.tokenId),
    ).toEqual({ status: "revoked" });
    expect(await get()).toBe(401);
  });
});

describe("whoever is responsible for an agent", () => {
  it("is of no matter to its work: locked, gone from the workspace or deleted", async () => {
    const agent = await newAgent("friend");
    await give(agent, "project_editor");
    const token = await newToken(agent);
    const task = await newTask();
    const works = async (title: string) => {
      const { version } = await read(task.id);
      const answer = call(token, "PATCH", `/tasks/${task.id}`, {
        version,
        title,
      });
      expect(await status(answer), title).toBe(200);
      expect((await read(task.id)).title).toBe(title);
    };
    const told = async (who: Name) =>
      (
        await listNotifications(actor(who), { limit: 50, after: null })
      ).items.filter(({ workspaceAgent }) => workspaceAgent?.id === agent.id);

    await works("vorher");
    expect(await lockAccount(as("instance"), ids.friend)).toEqual({
      status: "locked",
    });
    await works("gesperrt");
    expect(await told("owner")).toEqual([]);
    await unlockAccount(as("instance"), ids.friend);

    expect(await removeMember(as("owner"), ws.own, ids.friend)).toEqual({
      status: "removed",
    });
    await works("ausgeschieden");
    expect(await told("owner")).toMatchObject([
      { event: "agent_unattended", actor: null, workspaceId: ws.own },
    ]);
    expect(await told("admin")).toEqual([]);
    expect(
      sql(
        `SELECT responsible_id IS NULL FROM app.agent WHERE id = '${agent.id}'`,
      ),
    ).toBe("t");

    admin(`INSERT INTO app.workspace_member (workspace_id, user_id, role_id)
  VALUES ('${ws.own}', '${ids.friend}', ${role("member")});`);
    expect(
      await changeWorkspaceAgent(as("admin"), ws.own, agent.id, {
        responsibleId: ids.friend,
      }),
    ).toEqual({ status: "changed" });
    expect(await deleteAccount(as("instance"), ids.friend)).toEqual({
      status: "deleted",
    });
    await works("gelöscht");
    expect(await told("owner")).toHaveLength(2);
  });
});

describe("an agent for the tasks of a project", () => {
  it("is offered by who manages it, and chosen by who edits the task", async () => {
    const agent = await newAgent();
    const task = await newTask();
    const offer = (who: Name, offered = true) =>
      setProjectAgent(actor(who), team.project, agent.id, offered);
    // Without a role that edits there is nothing to offer.
    await give(agent, "project_commenter");
    expect(await offer("member")).toEqual({ status: "agent_not_found" });
    await change(agent, "project_editor");
    expect(await offer("colleague")).toEqual({ status: "forbidden" });
    expect(await enter(actor("colleague"), task.id, agent.id)).toMatchObject({
      status: "invalid",
      field: "agent",
    });
    expect(await offer("member")).toEqual({ status: "changed" });
    expect(
      await listProjectAgents(actor("member"), team.project),
    ).toMatchObject({
      agents: expect.arrayContaining([
        expect.objectContaining({ id: agent.id, offered: true }),
      ]),
    });
    expect(await listViewAgents(actor("colleague"), team.project)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: agent.id, selectable: true }),
      ]),
    );
    expect((await enter(actor("colleague"), task.id, agent.id)).status).toBe(
      "changed",
    );
    expect((await read(task.id)).agent?.id).toBe(agent.id);
    expect((await enter(actor("admin"), task.id, null)).status).toBe(
      "forbidden",
    );

    // Taken back it can no longer be chosen, and whoever has it keeps it.
    expect(await offer("member", false)).toEqual({ status: "changed" });
    expect((await read(task.id)).agent?.id).toBe(agent.id);
    const other = await newTask();
    expect(await enter(actor("colleague"), other.id, agent.id)).toMatchObject({
      status: "invalid",
    });
  });

  it("is not to be chosen once its token only comments", async () => {
    const agent = await newAgent();
    await give(agent, "project_editor");
    await setProjectAgent(actor("member"), team.project, agent.id, true);
    const token = await newToken(agent);
    const task = await newTask();
    await enter(actor("colleague"), task.id, agent.id);
    expect((await read(task.id)).agent?.id).toBe(agent.id);
    expect(
      await changeAgentToken(as("owner"), ws.own, agent.id, token.tokenId, {
        ...EVERYTHING,
        levels: inEveryArea("comment"),
        version: 1,
      }),
    ).toMatchObject({ status: "changed" });
    expect((await read(task.id)).agent).toBeNull();
    await enter(actor("colleague"), task.id, agent.id);
    expect((await read(task.id)).agent).toBeNull();
  });

  it("goes with its right in the project", async () => {
    const agent = await newAgent();
    await give(agent, "project_editor");
    await setProjectAgent(actor("member"), team.project, agent.id, true);
    const task = await newTask();
    await enter(actor("colleague"), task.id, agent.id);
    const offers = () =>
      sql(
        `SELECT count(*) FROM app.project_agent WHERE agent_id = '${agent.id}'`,
      );
    expect(offers()).toBe("1");
    await change(agent, "project_viewer");
    expect(offers()).toBe("0");
    expect((await read(task.id)).agent).toBeNull();

    await change(agent, "project_editor");
    expect(offers()).toBe("0");
    await setProjectAgent(actor("member"), team.project, agent.id, true);
    await removePlaceMember(
      "project",
      actor("member"),
      team.project,
      agent.account,
    );
    expect(offers()).toBe("0");
  });

  it("is not told of through a project that is hidden", async () => {
    const agent = await newAgent();
    const hidden = randomUUID();
    admin(`INSERT INTO app.project (id, workspace_id, name) VALUES ('${hidden}', '${ws.own}', 'Verborgen');
INSERT INTO app.place_member (place_id, workspace_id, kind, user_id, role_id) VALUES
  ('${hidden}', '${ws.own}', 'project', '${ids.member}', ${role("project_manager")}),
  ('${hidden}', '${ws.own}', 'project', '${agent.account}', ${role("project_editor")});`);
    await setProjectAgent(actor("member"), hidden, agent.id, true);
    const task = await newTask();
    admin(
      `INSERT INTO app.task_project (task_id, project_id, workspace_id) VALUES ('${task.id}', '${hidden}', '${ws.own}');`,
    );
    // The colleague edits the task through the other project.
    const refused = await enter(actor("colleague"), task.id, agent.id);
    expect(refused).toMatchObject({ status: "invalid", field: "agent" });
    expect(refused).toEqual(
      await enter(actor("colleague"), task.id, randomUUID()),
    );
    expect(
      acting(
        "colleague",
        `UPDATE app.task SET agent_id = '${agent.id}' WHERE id = '${task.id}';`,
      ),
    ).toMatch(/can be chosen in a project of the task/);
    expect((await enter(actor("member"), task.id, agent.id)).status).toBe(
      "changed",
    );
  });
});

describe("an agent of the workspace where it shows", () => {
  it("is offered and counted with no people, and marked among them", async () => {
    const agent = await newAgent();
    await give(agent, "project_editor");
    // The chat of a place says when guests read along. The only guest here has no place.
    expect(
      acting(
        "member",
        `SELECT count(*) FROM app.places_with_guests('${ws.own}') p WHERE p = '${team.project}';`,
      ),
    ).toBe("0");
    const group = randomUUID();
    sql(
      `INSERT INTO app.account_group (id, workspace_id, name) VALUES ('${group}', '${ws.own}', '${group}')`,
    );
    // Whatever offers, filters by or finds people.
    const scopes: PeopleScope[] = [
      { kind: "viewers", at: { placeIds: [team.project] } },
      { kind: "assignees", at: { placeIds: [team.project] } },
      { kind: "project_lead", projectId: team.project },
      { kind: "project_filter", workspaceId: ws.own },
      { kind: "search_filter" },
      { kind: "place_access", placeId: team.teamspace },
      { kind: "group_member", groupId: group },
      { kind: "agent_responsible", workspaceId: ws.own },
      { kind: "handover", workspaceId: ws.own },
      { kind: "inspection", workspaceId: ws.own },
    ];
    for (const scope of scopes) {
      const found = await findPeople(actor("owner"), scope, {
        limit: 100,
        byName: true,
      });
      expect(found?.items.map(({ id }) => id) ?? [], scope.kind).not.toContain(
        agent.account,
      );
      expect(
        await checkPeople(actor("owner"), scope, [agent.account]),
        scope.kind,
      ).toEqual([]);
    }
    const responsible = {
      kind: "agent_responsible",
      workspaceId: ws.own,
    } as const;
    expect(
      (await checkPeople(actor("owner"), responsible, [ids.colleague])).length,
    ).toBe(1);
    expect(
      await findPeople(actor("member"), responsible, { limit: 5 }),
    ).toBeNull();
    const known = await findWorkspacePeople(actor("owner"), ws.own, {
      limit: 100,
    });
    expect(known!.items.map(({ id }) => id)).not.toContain(agent.account);
    const access = await listAccessPeople(actor("owner"), ws.own, {
      limit: 100,
      after: null,
    });
    if (access.status !== "ok") throw new Error(access.status);
    expect(access.items.find(({ id }) => id === agent.account)).toMatchObject({
      agent: true,
      email: null,
      external: false,
    });
    expect(access.total).toBe(access.items.filter((it) => !it.agent).length);
    const places = await listAccessPlaces(actor("owner"), ws.own, {
      limit: 100,
      after: null,
    });
    if (places.status !== "ok") throw new Error(places.status);
    expect(
      places.items.find(({ id }) => id === team.project)!.agentCount,
    ).toBeGreaterThan(0);
  });

  it("reads its own instructions, which who manages it writes", async () => {
    const agent = await newAgent();
    const target = { kind: "agent" as const, id: agent.id };
    const text = "Antworte knapp.";
    expect(
      (await saveInstructions(actor("owner"), target, { text, version: 0 }))
        .status,
    ).toBe("saved");
    expect(await getInstructions(actor("member"), target)).toEqual({
      status: "not_found",
    });
    const token = await newToken(agent);
    expect(await getInstructions(token.actor, target)).toMatchObject({
      instructions: { text },
      changeDenied: "forbidden",
    });
    const me = await ok<{ email: string; agent: { workspace: boolean } }>(
      call(token, "GET", "/me"),
    );
    expect(me).toMatchObject({ email: "", agent: { workspace: true } });
  });

  it("stands in the audit log as what it is, and in the export without a token", async () => {
    const agent = await newAgent();
    await give(agent, "project_editor");
    await setProjectAgent(actor("member"), team.project, agent.id, true);
    await newToken(agent);
    const lines = await listAuditLines(actor("owner"), ws.own, {
      limit: 100,
      after: null,
    });
    if (lines.status !== "ok") throw new Error(lines.status);
    // What somebody does in a row shares a line, so its contents are asked for.
    const contents = await Promise.all(
      lines.items.map(({ id }) =>
        listAuditContents(actor("owner"), ws.own, id, {
          limit: 1000,
          after: null,
        }),
      ),
    );
    const about = contents
      .flatMap((page) => (page.status === "ok" ? page.items : []))
      .filter(
        ({ subject }) =>
          subject?.type === "account" && subject.id === agent.account,
      );
    expect(about.map(({ kind }) => kind)).toContain("agent");
    expect(about.map(({ kind }) => kind)).not.toContain("member");
    const exported = await listAgentsForExport(actor("owner"), ws.own);
    expect(exported.find(({ id }) => id === agent.id)).toMatchObject({
      offeredProjects: [team.project],
      responsible: { id: ids.colleague },
    });
    expect(JSON.stringify(exported)).not.toContain(`agent:${agent.account}`);
  });

  it("is told of with the agents of members to who manages it, and to nobody else", async () => {
    const shown = await listMemberAgents(as("owner"), ws.own);
    if (shown.status !== "ok") throw new Error(shown.status);
    // Every member has a token without a restriction, the guest reaches nothing with it.
    const whose = shown.agents.map(({ account }) => account.id);
    expect(whose).toContain(ids.member);
    expect(whose).not.toContain(ids.guest);
    expect(whose).not.toContain(ids.outsider);
    expect((await listMemberAgents(as("member"), ws.own)).status).toBe(
      "forbidden",
    );
  });
});
