import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  claimNextTask,
  claimTask,
  getNextTask,
  type NextTaskFilter,
} from "@/lib/agent-work";
import { deleteAccount } from "@/lib/accounts/administration";
import { changeAgent, createAgent, deleteAgent } from "@/lib/agents";
import { createAutomation } from "@/lib/automations";
import type { Actor } from "@/lib/auth/actor";
import { createOwnProject, handOverProjects } from "@/lib/projects";
import { search } from "@/lib/search";
import { listChanges } from "@/lib/sync";
import {
  addTaskToProject,
  changeTask,
  countTaskGroups,
  countWorkspaceTaskGroups,
  createTask,
  deleteTask,
  getTask,
  listHistory,
  listViewAgents,
  listTasksPage,
  listWorkspaceTasksPage,
  moveTaskToProject,
  removeTaskFromProject,
  restoreTask,
  type Task,
  type TaskChange,
} from "@/lib/tasks";
import { listTasksForExport } from "@/lib/tasks/export";
import {
  changeApiToken,
  createApiToken,
  revokeApiToken,
  type CreateApiTokenInput,
} from "@/lib/tokens";
import {
  actor,
  admin,
  as,
  call,
  ids,
  ok,
  openSessions,
  role,
  setRole,
  setUp,
  sql,
  team,
  tearDown,
  ws,
  type Name,
} from "./persoenlicher-bereich-daten";
import { psqlSession } from "./stack";

// The agent that is to do a task: who enters and removes it, who sees it, when it goes, and which tasks it gets. The
// operations run against the runtime role through psql-db.ts, what is said of the API over the API.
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

/** Further projects of the team with the member and the colleague as editors. */
const second: string = randomUUID();
const third: string = randomUUID();
const work: string = randomUUID();
const race: string = randomUUID();

type Agent = { id: string; tokenId: string; token: string; actor: Actor };
/** Everything but editing in projects. */
const COMMENTS = {
  levels: { projects: "comment", knowledge: "manage", bases: "manage" },
  rights: { delete: true, export: true, import: true },
} as const;
const scopeOf = (
  more: Partial<CreateApiTokenInput>,
): Omit<CreateApiTokenInput, "name"> => ({
  readOnly: more.levels ? undefined : false,
  allWorkspaces: !more.projectIds && !more.workspaceIds,
  ...{ workspaceIds: [], projectIds: [], teamspaceIds: [], baseIds: [] },
  ...more,
});
async function addToken(
  who: Name,
  agentId: string,
  more: Partial<CreateApiTokenInput> = {},
): Promise<Agent> {
  const name = `Token ${randomUUID().slice(0, 8)}`;
  const made = await createApiToken(as(who), {
    ...{ name, agentId },
    ...scopeOf(more),
  });
  if (made.status !== "created") throw new Error(made.status);
  const tokenId = made.summary.id;
  return {
    ...{ id: agentId, tokenId, token: made.token },
    actor: { accountId: ids[who], tokenId },
  };
}
async function newAgent(
  who: Name,
  name: string,
  more?: Partial<CreateApiTokenInput>,
): Promise<Agent> {
  const made = await createAgent(as(who), { name });
  if (made.status !== "created") throw new Error(made.status);
  return addToken(who, made.agent.id, more);
}
const revoke = (who: Name, { tokenId }: Agent) =>
  revokeApiToken(as(who), tokenId);

async function newTask(
  who: Actor,
  more: Partial<TaskChange> = {},
  project: string = team.project,
): Promise<Task> {
  const made = await createTask(who, project, { title: "Aufgabe", ...more });
  if (made.status !== "created") throw new Error(JSON.stringify(made));
  return made.task;
}
const read = async (id: string, who: Actor = actor("colleague")) =>
  (await getTask(who, id)) as Task;
const agentOf = async (id: string) => (await read(id)).agent?.id ?? null;
/** The answer of a change of the agent on the present version. */
const enter = async (who: Actor, id: string, agent: string | null) => {
  const version = Number(
    sql(`SELECT version FROM app.task WHERE id = '${id}'`),
  );
  return changeTask(who, id, { version, agent });
};
const refused = { status: "invalid", field: "agent" };
/** As the runtime role for the account, or for its token, and never kept. */
const raw = (who: Actor, statement: string) =>
  psqlSession(
    "buketz_app",
    `BEGIN;
SELECT set_config('buketz.acting_account', '${who.accountId}', true), set_config('buketz.acting_token', '${who.tokenId ?? ""}', true) \\g /dev/null
${statement}
ROLLBACK;`,
  );
const past = async (id: string, who: Actor = actor("colleague")) => {
  const page = await listHistory(who, id, {
    ...{ descending: false, limit: 100, after: null },
  });
  if (page.status !== "ok") throw new Error(page.status);
  return page.items
    .filter(({ field }) => field === "agent")
    .map(({ oldValue, newValue }) => [oldValue, newValue]);
};
const position = () =>
  Number(
    sql(
      `SELECT last_seq FROM app.change_head WHERE workspace_id = '${ws.own}'`,
    ),
  );
/** Whether others were told of a change of the task since then. */
async function told(after: number, id: string): Promise<boolean> {
  const page = await listChanges(actor("colleague"), ws.own, {
    ...{ after, limit: 100 },
  });
  if (page.status !== "ok") throw new Error(page.status);
  return page.items.some((it) => it.type === "task" && it.id === id);
}
/** Changes something, by which exactly these tasks lose their agent, with an entry and a new version. */
async function loses(tasks: string[], change: () => unknown): Promise<void> {
  const before = await Promise.all(tasks.map((id) => read(id)));
  const from = position();
  await change();
  for (const task of before) {
    const now = await read(task.id);
    expect(now.agent, task.title).toBeNull();
    expect(now.version, task.title).toBeGreaterThan(task.version);
    expect((await past(task.id)).at(-1), task.title).toEqual([
      task.agent,
      null,
    ]);
    expect(await told(from, task.id), task.title).toBe(true);
  }
}

const mine = {} as Record<"one" | "two", Agent>;
let theirs: Agent;

beforeAll(async () => {
  setUp();
  openSessions();
  admin(`INSERT INTO app.project (id, workspace_id, name) VALUES
  ('${second}', '${ws.own}', 'Zweites'), ('${third}', '${ws.own}', 'Drittes'), ('${work}', '${ws.own}', 'Arbeit'), ('${race}', '${ws.own}', 'Wettlauf');
INSERT INTO app.place_member (place_id, workspace_id, kind, user_id, role_id)
  SELECT p, '${ws.own}', 'project', u, ${role("project_editor")}
    FROM unnest('{${second},${third},${work},${race}}'::uuid[]) p, unnest('{${ids.member},${ids.colleague}}'::uuid[]) u;`);
  mine.one = await newAgent("member", "Eins");
  mine.two = await newAgent("member", "Zwei");
  theirs = await newAgent("colleague", "Fremd");
});
afterAll(tearDown);

describe("entering an agent", () => {
  it("shows everybody who sees the task its name and whose it is", async () => {
    const task = await newTask(actor("member"));
    expect(task.agent).toBeNull();
    const changed = await enter(actor("member"), task.id, mine.one.id);
    const agent = {
      ...{ id: mine.one.id, name: "Eins" },
      account: { id: ids.member, name: "Konto member" },
    };
    expect(changed).toMatchObject({
      status: "changed",
      task: { agent, version: task.version + 1, claim: null },
    });
    for (const n of ["colleague", "admin", "owner"] as const) {
      expect((await read(task.id, actor(n))).agent, n).toEqual(agent);
    }
    expect(await past(task.id)).toEqual([[null, agent]]);

    // Under its present name, also where it was once.
    await changeAgent(as("member"), mine.one.id, { name: "Eins neu" });
    expect((await read(task.id)).agent?.name).toBe("Eins neu");
    await enter(actor("colleague"), task.id, null);
    expect(await past(task.id)).toEqual([
      [null, { ...agent, name: "Eins neu" }],
      [{ ...agent, name: "Eins neu" }, null],
    ]);
    await changeAgent(as("member"), mine.one.id, { name: "Eins" });
  });

  it("tells nothing of an agent that the task does not name, or to whoever does not see it", async () => {
    const task = await newTask(actor("member"), { agent: mine.one.id });
    const shown = (n: Name, agent: string) =>
      raw(
        actor(n),
        `SELECT 'shows ' || COALESCE(app.shown_agent('${agent}', '${task.id}') ->> 'name', '-');`,
      );
    expect(shown("admin", mine.one.id)).toBe("shows Eins");
    expect(shown("admin", mine.two.id)).toBe("shows -");
    expect(shown("guest", mine.one.id)).toBe("shows -");
    expect(shown("outsider", mine.one.id)).toBe("shows -");
    // What it once was is part of the history, which a viewer does not read.
    await enter(actor("member"), task.id, mine.two.id);
    expect(shown("colleague", mine.one.id)).toBe("shows Eins");
    expect(shown("admin", mine.one.id)).toBe("shows -");
    expect(
      raw(
        actor("colleague"),
        `SELECT 'sees ' || count(*) FROM app.agent WHERE id = '${mine.two.id}';`,
      ),
    ).toBe("sees 0");
  });

  it("takes only an own one, also past the app", async () => {
    const task = await newTask(actor("member"));
    for (const who of [actor("member"), mine.one.actor]) {
      for (const agent of [theirs.id, randomUUID(), "x"]) {
        expect(await enter(who, task.id, agent)).toMatchObject(refused);
      }
      expect(
        await createTask(who, team.project, { title: "x", agent: theirs.id }),
      ).toMatchObject(refused);
      expect(
        raw(
          who,
          `UPDATE app.task SET agent_id = '${theirs.id}' WHERE id = '${task.id}';`,
        ),
      ).toContain("only an own agent can be entered");
    }
    // A session has no agent that acts.
    expect(await enter(actor("member"), task.id, "me")).toMatchObject(refused);
    expect(await agentOf(task.id)).toBeNull();
  });

  it("lets an agent enter and remove itself alone", async () => {
    const task = await newTask(actor("member"));
    expect(await enter(mine.one.actor, task.id, "me")).toMatchObject({
      status: "changed",
      task: { agent: { id: mine.one.id } },
    });
    for (const [who, agent] of [
      [mine.two.actor, "me"],
      [mine.two.actor, null],
      [theirs.actor, "me"],
      [theirs.actor, null],
      [mine.one.actor, mine.two.id],
    ] as const) {
      expect(await enter(who, task.id, agent)).toMatchObject(refused);
      const id =
        agent === "me" ? (who === theirs.actor ? theirs : mine.two).id : agent;
      expect(
        raw(
          who,
          `UPDATE app.task SET agent_id = ${id === null ? "NULL" : `'${id}'`} WHERE id = '${task.id}';`,
        ),
      ).toMatch(
        /only a person replaces or removes|only an own agent can be entered/,
      );
    }
    // What stays as it is, is no replacement.
    expect(await enter(mine.one.actor, task.id, mine.one.id)).toMatchObject({
      status: "changed",
    });
    expect(await enter(mine.one.actor, task.id, null)).toMatchObject({
      status: "changed",
      task: { agent: null },
    });
    const made = await newTask(mine.two.actor, { agent: "me" });
    expect(made.agent?.id).toBe(mine.two.id);
  });

  it("lets a person who may edit replace and remove any", async () => {
    const task = await newTask(mine.one.actor, { agent: "me" });
    expect(await enter(actor("admin"), task.id, null)).toEqual({
      status: "forbidden",
    });
    expect(await enter(actor("colleague"), task.id, theirs.id)).toMatchObject({
      task: { agent: { id: theirs.id } },
    });
    expect(await enter(actor("member"), task.id, null)).toMatchObject({
      task: { agent: null },
    });
  });

  it("takes one agent of several that enter themselves at the same time", async () => {
    const task = await newTask(actor("member"));
    const answers = await Promise.all(
      [mine.one, mine.two, theirs].map((agent) =>
        enter(agent.actor, task.id, "me"),
      ),
    );
    expect(answers.map(({ status }) => status).sort()).toEqual([
      ...["changed", "version_conflict", "version_conflict"],
    ]);
    expect(await past(task.id)).toHaveLength(1);
  });

  it("needs a token of the agent that may edit there, once it has a valid one", async () => {
    const task = await newTask(actor("member"));
    const reads = await newAgent("member", "Liest", { readOnly: true });
    const comments = await newAgent("member", "Kommentiert", COMMENTS);
    const elsewhere = await newAgent("member", "Woanders", {
      projectIds: [second],
    });
    for (const agent of [reads.id, comments.id, elsewhere.id]) {
      expect(await enter(actor("member"), task.id, agent)).toMatchObject(
        refused,
      );
      // The database takes it for a right that was lost a moment ago.
      expect(
        raw(
          actor("member"),
          `WITH u AS (UPDATE app.task SET agent_id = '${agent}' WHERE id = '${task.id}' RETURNING agent_id)
SELECT 'agent ' || COALESCE(agent_id::text, '-') FROM u;`,
        ),
      ).toBe("agent -");
    }
    // One token of several is enough.
    await addToken("member", reads.id, { projectIds: [team.project] });
    expect(await enter(actor("member"), task.id, reads.id)).toMatchObject({
      task: { agent: { id: reads.id } },
    });
    const there = await newTask(
      actor("member"),
      { agent: elsewhere.id },
      second,
    );
    expect(there.agent?.id).toBe(elsewhere.id);
  });
});

describe("losing the right to edit", () => {
  it("empties the field with the role and the membership of its account", async () => {
    const here = await newTask(actor("member"), { agent: mine.one.id });
    const both = await newTask(actor("member"), { agent: mine.two.id });
    await addTaskToProject(actor("member"), both.id, second, both.version);
    const other = await newTask(actor("colleague"), { agent: theirs.id });
    await loses([here.id], () =>
      setRole("member", "project_viewer", team.project),
    );
    // Where it may still edit in another project, and for others, nothing changes.
    expect(await agentOf(both.id)).toBe(mine.two.id);
    expect(await agentOf(other.id)).toBe(theirs.id);
    await loses([both.id], () =>
      admin(
        `DELETE FROM app.place_member WHERE place_id = '${second}' AND user_id = '${ids.member}';`,
      ),
    );
    setRole("member", "project_editor", team.project);
    admin(`INSERT INTO app.place_member (place_id, workspace_id, kind, user_id, role_id)
  VALUES ('${second}', '${ws.own}', 'project', '${ids.member}', ${role("project_editor")});`);
  });

  it("empties it for an owner of the workspace who is none any more", async () => {
    const agent = await newAgent("owner", "Vom Owner");
    const task = await newTask(actor("owner"), { agent: agent.id });
    const kept = await newTask(actor("owner"), { agent: agent.id }, second);
    admin(`INSERT INTO app.place_member (place_id, workspace_id, kind, user_id, role_id)
  VALUES ('${second}', '${ws.own}', 'project', '${ids.owner}', ${role("project_editor")});`);
    const become = (key: string) =>
      admin(
        `UPDATE app.workspace_member SET role_id = ${role(key)} WHERE workspace_id = '${ws.own}' AND user_id = '${ids.owner}';`,
      );
    admin(`INSERT INTO app.workspace_member (workspace_id, user_id, role_id)
  VALUES ('${ws.own}', '${ids.instance}', ${role("owner")});`);
    await loses([task.id], () => become("member"));
    expect(await agentOf(kept.id)).toBe(agent.id);
    become("owner");
    admin(
      `DELETE FROM app.workspace_member WHERE workspace_id = '${ws.own}' AND user_id = '${ids.instance}';
DELETE FROM app.place_member WHERE place_id = '${second}' AND user_id = '${ids.owner}';`,
    );
  });

  it("empties it once no token of the agent reaches the task", async () => {
    const agent = await newAgent("member", "Mehrere Tokens");
    const spare = await addToken("member", agent.id, {
      projectIds: [team.project, second],
    });
    const task = await newTask(agent.actor, { agent: "me" });
    const there = await newTask(agent.actor, { agent: "me" }, second);
    const away = await newTask(agent.actor, { agent: "me" }, third);
    await loses([away.id], () => revoke("member", agent));
    expect(await agentOf(task.id)).toBe(agent.id);
    await loses([there.id], async () =>
      expect(
        await changeApiToken(as("member"), spare.tokenId, {
          ...{ name: "Enger", version: 1 },
          ...scopeOf({ projectIds: [team.project] }),
        }),
      ).toMatchObject({ status: "changed" }),
    );
    expect(await agentOf(task.id)).toBe(agent.id);
    await loses([task.id], async () =>
      expect(
        await changeApiToken(as("member"), spare.tokenId, {
          ...{ name: "Kommentiert", version: 2 },
          ...scopeOf({ projectIds: [team.project], ...COMMENTS }),
        }),
      ).toMatchObject({ status: "changed" }),
    );
  });

  it("keeps an agent without a valid token until the next one reaches less", async () => {
    const made = await createAgent(as("member"), { name: "Unverbunden" });
    if (made.status !== "created") throw new Error(made.status);
    const { id } = made.agent;
    const here = await newTask(actor("member"), { agent: id });
    const there = await newTask(actor("member"), { agent: id }, second);
    const first = await addToken("member", id);
    await revoke("member", first);
    expect(await agentOf(here.id)).toBe(id);
    expect(await agentOf(there.id)).toBe(id);
    await loses([there.id], () =>
      addToken("member", id, { projectIds: [team.project] }),
    );
    expect(await agentOf(here.id)).toBe(id);
    // Without a token it is deleted as well.
    const bare = await createAgent(as("member"), { name: "Nie verbunden" });
    if (bare.status !== "created") throw new Error(bare.status);
    const last = await newTask(actor("member"), { agent: bare.agent.id });
    await loses([last.id], () => deleteAgent(as("member"), bare.agent.id));
  });

  it("empties it when the agent is deleted", async () => {
    const agent = await newAgent("member", "Wird gelöscht");
    await addToken("member", agent.id);
    const task = await newTask(agent.actor, { agent: "me" });
    const other = await newTask(agent.actor, { agent: "me" });
    const deleted = await deleteTask(actor("member"), other.id, 1);
    if (deleted.status !== "deleted") throw new Error(deleted.status);
    await loses([task.id], async () =>
      expect(await deleteAgent(as("member"), agent.id)).toEqual({
        status: "deleted",
      }),
    );
    // One in the trash as well, so it does not come back with it.
    const { id, version } = deleted.task;
    expect(
      await restoreTask(actor("member"), id, Number(version) + 1),
    ).toMatchObject({ status: "restored", task: { agent: null } });
  });

  it("empties it when the account is deleted, and nothing goes on naming the agent", async () => {
    admin(`INSERT INTO app.place_member (place_id, workspace_id, kind, user_id, role_id)
  VALUES ('${second}', '${ws.own}', 'project', '${ids.friend}', ${role("project_editor")});`);
    const agent = await newAgent("friend", "Unvergessen");
    const { id, version } = await newTask(agent.actor, { agent: "me" }, second);
    // The answer is kept for a repeated request.
    await ok(
      call("colleague", "PATCH", `/tasks/${id}`, { version, title: "Neu" }),
    );
    const kept = (text: string) =>
      sql(
        `SELECT count(*) FROM app.idempotency_key WHERE response_body LIKE '%"agent":{"id":"${agent.id}","name":"${text}"%'`,
      );
    expect(kept("Unvergessen")).toBe("1");
    const from = position();
    expect(await deleteAccount(as("instance"), ids.friend)).toEqual({
      status: "deleted",
    });
    expect(await agentOf(id)).toBeNull();
    expect(await told(from, id)).toBe(true);
    const gone = {
      ...{ id: agent.id, name: "Gelöschtes Token" },
      account: { id: ids.friend, name: "Gelöschtes Konto" },
    };
    expect(await past(id)).toEqual([[gone, null]]);
    expect(kept("Unvergessen")).toBe("0");
    expect(kept("Gelöschtes Token")).toBe("1");
  });

  it("empties it when the task leaves the projects in which the agent may edit", async () => {
    const agent = await newAgent("member", "Nur hier", {
      projectIds: [team.project],
    });
    const added = async () => {
      const { id, version } = await newTask(agent.actor, { agent: "me" });
      const both = await addTaskToProject(actor("member"), id, second, version);
      if (both.status !== "ok") throw new Error(both.status);
      expect(both.task.agent?.id).toBe(agent.id);
      return both.task;
    };
    const removed = await added();
    await loses([removed.id], () =>
      removeTaskFromProject(
        actor("colleague"),
        removed.id,
        team.project,
        removed.version,
      ),
    );
    // Another agent may move it, and takes this one out by that alone.
    const moved = await newTask(agent.actor, { agent: "me" });
    await loses([moved.id], async () => {
      const result = await moveTaskToProject(theirs.actor, moved.id, {
        ...{ from: team.project, to: second, version: moved.version },
      });
      expect(result).toMatchObject({ status: "moved", task: { agent: null } });
    });
    const kept = await added();
    expect(
      await removeTaskFromProject(
        actor("member"),
        kept.id,
        second,
        kept.version,
      ),
    ).toMatchObject({ status: "removed" });
    expect(await agentOf(kept.id)).toBe(agent.id);
  });

  it("empties it when the last project in which the agent may edit is deleted for good", async () => {
    const place = randomUUID();
    admin(`INSERT INTO app.project (id, workspace_id, name) VALUES ('${place}', '${ws.own}', 'Vergeht');
INSERT INTO app.place_member (place_id, workspace_id, kind, user_id, role_id)
  VALUES ('${place}', '${ws.own}', 'project', '${ids.member}', ${role("project_manager")});`);
    const agent = await newAgent("member", "Nur dort", { projectIds: [place] });
    const { id, version } = await newTask(agent.actor, { agent: "me" }, place);
    await addTaskToProject(actor("member"), id, second, version);
    admin(
      `INSERT INTO app.trashed_place (place_id, workspace_id, kind, deleted_by) VALUES ('${place}', '${ws.own}', 'project', '${ids.member}');`,
    );
    // It may come back until then.
    expect(await agentOf(id)).toBe(agent.id);
    await loses([id], () =>
      admin(
        `SELECT app.purge_place_content('${place}', '${ws.own}', '${ids.member}', 100);`,
      ),
    );
  });

  it("keeps it in the trash, without a new choice after the task came back", async () => {
    const task = await newTask(actor("member"), { agent: mine.one.id });
    const gone = await deleteTask(actor("member"), task.id, task.version);
    if (gone.status !== "deleted") throw new Error(gone.status);
    const back = await restoreTask(
      actor("colleague"),
      task.id,
      Number(gone.task.version),
    );
    expect(back).toMatchObject({ task: { agent: { id: mine.one.id } } });
  });

  it("never lets a right end and the agent be entered at the same time", async () => {
    // Connected elsewhere all along, so that the end of the other token is the end of its right.
    const agent = await newAgent("member", "Gleichzeitig", {
      projectIds: [second],
    });
    for (let round = 0; round < 3; round += 1) {
      const task = await newTask(actor("member"));
      const spare = await addToken("member", agent.id);
      await Promise.all([
        enter(actor("member"), task.id, agent.id),
        revoke("member", spare),
      ]);
      expect(await agentOf(task.id)).toBeNull();
    }
  });
});

describe("a task that also lies in a personal area", () => {
  const own = async (n: Name, name: string) => {
    const made = await createOwnProject(actor(n), ws.own, name);
    if (made.status !== "created") throw new Error(made.status);
    return made.project.id;
  };

  it("takes only an agent that may edit in the team, and tells the team nothing", async () => {
    const project = await own("member", "Privat");
    const agent = await newAgent("member", "Nur privat", {
      projectIds: [project],
    });
    const task = await newTask(agent.actor, { agent: "me" }, project);
    const shared = await newTask(actor("member"), { agent: mine.one.id });
    const from = position();
    const { version } = shared;
    await addTaskToProject(actor("member"), shared.id, project, version);
    expect(await enter(actor("member"), shared.id, agent.id)).toMatchObject(
      refused,
    );
    const there = await removeTaskFromProject(
      actor("member"),
      shared.id,
      project,
      version,
    );
    expect(there).toMatchObject({ status: "removed" });
    expect((await read(shared.id)).version).toBe(version);
    expect(await agentOf(shared.id)).toBe(mine.one.id);
    expect(await told(from, shared.id)).toBe(false);

    // In the team the token gives no right any more.
    const entered = await addTaskToProject(
      actor("member"),
      task.id,
      team.project,
      task.version,
    );
    expect(entered).toMatchObject({ status: "ok", task: { agent: null } });
  });

  it("loses the agent of whoever may not edit after the project was handed over", async () => {
    const project = await own("member", "Übergabe");
    admin(`INSERT INTO app.place_member (place_id, workspace_id, kind, user_id, role_id)
  VALUES ('${project}', '${ws.own}', 'project', '${ids.colleague}', ${role("project_editor")});`);
    const task = await newTask(
      actor("member"),
      { agent: mine.one.id },
      project,
    );
    const kept = await newTask(
      actor("colleague"),
      { agent: theirs.id },
      project,
    );
    await loses([task.id], async () =>
      expect(
        await handOverProjects(
          actor("member"),
          ws.own,
          [{ id: project, version: 1 }],
          { managerIds: [ids.colleague] },
        ),
      ).toMatchObject({ status: "handed_over" }),
    );
    expect(await agentOf(kept.id)).toBe(theirs.id);
  });
});

describe("the tasks of an agent", () => {
  const next = async (who: Actor, filter: NextTaskFilter = {}) =>
    (await getNextTask(who, { project: [work], ...filter }, ["id"])).task?.id ??
    null;
  const made = {} as Record<"one" | "two" | "theirs" | "free", string>;

  beforeAll(async () => {
    const add = async (agent: string | null, priority: Task["priority"]) =>
      (await newTask(actor("member"), { agent, priority }, work)).id;
    made.theirs = (
      await newTask(theirs.actor, { agent: "me", priority: "urgent" }, work)
    ).id;
    made.two = await add(mine.two.id, "high");
    made.free = await add(null, "medium");
    made.one = await add(mine.one.id, "low");
  });

  it("come next for it alone, and those without an agent for all", async () => {
    expect(await next(mine.one.actor)).toBe(made.free);
    expect(await next(mine.two.actor)).toBe(made.two);
    expect(await next(theirs.actor)).toBe(made.theirs);
    expect(await next(actor("member"))).toBe(made.free);
    expect(await next(mine.one.actor, { agent: ["me"] })).toBe(made.one);
    expect(await next(mine.two.actor, { agent: ["me"] })).toBe(made.two);
    expect(await next(mine.two.actor, { agent: ["none"] })).toBe(made.free);
    expect(await next(mine.two.actor, { agent: ["me", "none"] })).toBe(
      made.two,
    );
    // A session has no agent.
    expect(await next(actor("member"), { agent: ["me"] })).toBeNull();
    expect(
      await next(mine.one.actor, { agent: ["me"], project: [second] }),
    ).toBeNull();
  });

  it("are claimed by no other agent, but by a person", async () => {
    for (const other of [mine.two, theirs]) {
      expect(await claimTask(other.actor, made.one)).toEqual({
        status: "other_agent",
      });
    }
    expect(await claimTask(mine.two.actor, made.free)).toMatchObject({
      status: "claimed",
    });
    sql(`DELETE FROM app.task_claim WHERE task_id = '${made.free}'`);
    expect(await claimTask(actor("colleague"), made.one)).toMatchObject({
      status: "claimed",
    });
    expect(await next(mine.one.actor, { agent: ["me"] })).toBeNull();
    sql(`DELETE FROM app.task_claim WHERE task_id = '${made.one}'`);
  });

  it("are given out once, each to its agent, to many at the same time", async () => {
    const expected: Record<string, string[]> = { one: [], two: [], free: [] };
    for (let index = 0; index < 3; index += 1) {
      for (const [key, agent] of [
        ["one", mine.one.id],
        ["two", mine.two.id],
        ["free", null],
      ] as const) {
        const priority = agent ? "high" : "none";
        const { id } = await newTask(
          actor("member"),
          { agent, priority },
          race,
        );
        expected[key]!.push(id);
      }
    }
    const claim = async (who: Agent) =>
      (await claimNextTask(who.actor, { project: [race] }, 5, ["id"])).task?.id;
    const taken = await Promise.all(
      [mine.one, mine.one, mine.one, mine.two, mine.two, mine.two].map(claim),
    );
    expect(taken.slice(0, 3).sort()).toEqual(expected.one!.sort());
    expect(taken.slice(3).sort()).toEqual(expected.two!.sort());
    const rest = await Promise.all([mine.one, mine.two, theirs].map(claim));
    expect(rest.sort()).toEqual(expected.free!.sort());
    expect(await claim(mine.one)).toBeUndefined();
  });

  it("are what the lists find by the agent", async () => {
    const page = {
      ...{ sort: "createdAt" as const, descending: false, limit: 100 },
      ...{ after: null, fields: ["id"] as const },
    };
    const found = async (who: Actor, agent: (string | null)[]) => {
      const lists = [
        await listTasksPage(who, work, { ...page, filter: { agent } }),
        await listWorkspaceTasksPage(who, ws.own, {
          ...{ ...page, filter: { agent, project: [work] } },
        }),
      ].map((list) => {
        if (list.status !== "ok") throw new Error(list.status);
        return list.items.map(({ id }) => id);
      });
      expect(lists[1]).toEqual(lists[0]);
      return lists[0];
    };
    expect(await found(mine.one.actor, ["me"])).toEqual([made.one]);
    expect(await found(actor("owner"), ["me"])).toEqual([]);
    expect(await found(actor("member"), [null])).toEqual([made.free]);
    expect(await found(actor("member"), [theirs.id, null])).toEqual([
      ...[made.theirs, made.free],
    ]);
    expect(await found(mine.two.actor, ["me", theirs.id])).toEqual([
      ...[made.theirs, made.two],
    ]);
  });

  it("are read, changed, found and claimed over the API", async () => {
    const path = `/tasks/${made.one}`;
    const { version, agent } = await ok<Task>(call(theirs, "GET", path));
    expect(agent).toEqual({
      ...{ id: mine.one.id, name: "Eins" },
      account: { id: ids.member, name: "Konto member" },
    });
    const change = (who: Agent, body: object) => call(who, "PATCH", path, body);
    await ok(change(theirs, { version, agent: "me" }), 400);
    const freed = await ok<Task>(change(mine.one, { version, agent: null }));
    expect(freed.agent).toBeNull();
    const taken = await ok<Task>(
      change(mine.one, { version: freed.version, agent: "me" }),
    );
    expect(taken.agent?.id).toBe(mine.one.id);

    const idOf = async (who: Agent, query: string) =>
      (
        await ok<{ task: { id: string } | null }>(
          call(who, "GET", `/next-task?project=${work}${query}`),
        )
      ).task?.id;
    expect(await idOf(mine.one, "&agent=me")).toBe(made.one);
    expect(await idOf(mine.two, "")).toBe(made.two);
    await ok(call(mine.one, "GET", "/next-task?agent=all"), 400);
    const listed = await ok<{ data: { id: string }[] }>(
      call(mine.one, "GET", `/projects/${work}/tasks?agent=me&fields=id`),
    );
    expect(listed.data).toEqual([{ id: made.one }]);
    const answer = await ok<{ error: { code: string } }>(
      call(theirs, "POST", `${path}/claim`, {}),
      409,
    );
    expect(answer.error.code).toBe("other_agent");
  });
});

describe("an agent in views, search, events and exports", () => {
  const place: string = randomUUID();
  const hook: string = randomUUID();
  const made = {} as Record<"one" | "theirs" | "free", string>;

  beforeAll(async () => {
    admin(`INSERT INTO app.project (id, workspace_id, name) VALUES ('${place}', '${ws.own}', 'Ansichten');
INSERT INTO app.place_member (place_id, workspace_id, kind, user_id, role_id)
  SELECT '${place}', '${ws.own}', 'project', u, ${role("project_editor")}
    FROM unnest('{${ids.member},${ids.colleague}}'::uuid[]) u;`);
    const at = async (who: Name, agent: string | null) =>
      (await newTask(actor(who), { title: "Sichtung", agent }, place)).id;
    made.one = await at("member", mine.one.id);
    made.theirs = await at("colleague", theirs.id);
    made.free = await at("member", null);
  });

  it("is what tasks are counted by, and what a view names", async () => {
    const expected = expect.arrayContaining([
      { value: mine.one.id, count: 1 },
      { value: theirs.id, count: 1 },
      { value: null, count: 1 },
    ]);
    for (const counted of [
      await countTaskGroups(actor("colleague"), place, {
        ...{ filter: {}, groupBy: "agent" },
      }),
      await countWorkspaceTaskGroups(actor("colleague"), ws.own, {
        ...{ filter: { project: [place] }, groupBy: "agent" },
      }),
    ]) {
      expect(counted).toMatchObject({ status: "ok", groups: expected });
    }
    const names = async (who: Name) =>
      (await listViewAgents(actor(who), place)).map(({ name }) => name);
    // The named ones and the own ones to enter, nobody else's.
    expect(await names("colleague")).toEqual(
      expect.arrayContaining(["Eins", "Fremd"]),
    );
    expect(await names("colleague")).not.toContain("Zwei");
    expect(await names("member")).toEqual(
      expect.arrayContaining(["Eins", "Fremd", "Zwei"]),
    );
    expect(await names("outsider")).toEqual([]);
  });

  it("is what the search narrows tasks to", async () => {
    const found = async (who: Actor, agent: string[], text = "") =>
      (
        await search(who, {
          ...{ text, filter: { agent }, limit: 50, after: null, counts: false },
        })
      ).items.map(({ id }) => id);
    expect(await found(actor("member"), [theirs.id])).toContain(made.theirs);
    expect(await found(actor("member"), [theirs.id])).not.toContain(made.one);
    expect(await found(mine.one.actor, ["me"], "Sichtung")).toEqual([made.one]);
    expect(await found(actor("member"), ["me"])).toEqual([]);
    expect(await found(actor("outsider"), [theirs.id])).toEqual([]);
  });

  it("is told by webhooks and sets rules off", async () => {
    admin(`INSERT INTO app.webhook (id, workspace_id, project_id, account_id, url, events, secret)
      VALUES ('${hook}', '${ws.own}', '${place}', '${ids.owner}', 'https://example.org/', '{task.updated}', 'x');`);
    const rule = async (value?: null) => {
      const created = await createAutomation(actor("owner"), place, {
        trigger: {
          type: "task.field_changed",
          field: "agent",
          ...(value === null ? { value } : {}),
        },
        action: { type: "notify", accountId: null },
      });
      if (created.status !== "created") throw new Error(created.status);
      return created.automation.id;
    };
    const changed = await rule();
    const emptied = await rule(null);
    expect(
      await createAutomation(actor("owner"), place, {
        trigger: {
          type: "task.field_changed",
          field: "agent",
          value: mine.one.id,
        },
        action: { type: "notify", accountId: null },
      }),
    ).toMatchObject({ status: "invalid" });
    expect(
      await createAutomation(actor("owner"), place, {
        trigger: { type: "task.created" },
        action: { type: "set_field", field: "agent", value: mine.one.id },
      }),
    ).toMatchObject({ status: "invalid" });

    const runs = (automation: string) =>
      Number(
        sql(
          `SELECT count(*) FROM app.automation_run WHERE automation_id = '${automation}'`,
        ),
      );
    await enter(actor("member"), made.free, mine.one.id);
    expect([runs(changed), runs(emptied)]).toEqual([1, 0]);
    await enter(actor("member"), made.free, null);
    expect([runs(changed), runs(emptied)]).toEqual([2, 1]);
    expect(
      sql(
        `SELECT string_agg(c ->> 'newValue', ',' ORDER BY d.seq) || ' ' || count(*)
           FROM app.webhook_delivery d, jsonb_array_elements(d.payload #> '{data,changes}') c
          WHERE d.webhook_id = '${hook}' AND c ->> 'field' = 'agent'`,
      ),
    ).toBe(`${mine.one.id} 2`);
  });

  it("is part of the export, with whose it is", async () => {
    const page = await listTasksForExport(actor("colleague"), ws.own, {
      ...{ limit: 500, after: null },
    });
    expect(
      page.items.find(({ task }) => task.id === made.one)?.task.agent,
    ).toEqual({
      ...{ id: mine.one.id, name: "Eins" },
      account: { id: ids.member, name: "Konto member" },
    });
  });
});
