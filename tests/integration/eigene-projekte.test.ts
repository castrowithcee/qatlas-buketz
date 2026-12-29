import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { deleteAccount } from "@/lib/accounts/administration";
import {
  addProjectMember,
  changeProject,
  changeProjectMemberRole,
  createOwnProject,
  getProject,
  getWorkspaceProjects,
  listOwnProjects,
  listProjectMembers,
  listProjectsPage,
  removeProjectMember,
} from "@/lib/projects";
import { listGroupCandidates } from "@/lib/groups";
import { listChanges } from "@/lib/sync";
import {
  getMyTaskSetup,
  moveTaskToProject,
  previewProjectMove,
  previewSharing,
} from "@/lib/tasks";
import { createApiToken, listScopeOptions } from "@/lib/tokens";
import { PROJECT_PERMISSIONS } from "@/lib/permissions";
import {
  acting,
  actor,
  admin,
  as,
  call,
  ids,
  newPage,
  ok,
  openSessions,
  role,
  roleId,
  setUp,
  sql,
  status,
  tearDown,
  team,
  ws,
  type Doc,
  type Name,
} from "./persoenlicher-bereich-daten";
import { waitFor } from "./stack";

// Projects in a personal area: how they arise, who may do what in them, what happens when somebody
// loses the right to have one or leaves, tokens, tasks that lie in the team as well and the
// conversion of a field. That nobody else learns of them is in
// eigene-projekte-sichtbarkeit.test.ts. The operations run against the runtime role through
// psql-db.ts, the rest over the API.
vi.mock("@/lib/db", async () => import("./psql-db"));
vi.mock("@/lib/auth/access", () => {
  const passes = (headers: Headers) => ({
    ok: true,
    session: { user: { id: headers.get("x-account") } },
  });
  return {
    checkInstanceAdmin: passes,
    checkWorkspacePermission: passes,
    getSessionFor: (headers: Headers) => ({
      user: { id: headers.get("x-account") },
      session: { id: headers.get("x-account") },
    }),
  };
});
vi.mock("@/lib/auth/server", () => ({
  unusablePasswordHash: async () => "unusable",
  sendPasswordResetByAdmin: vi.fn(async () => true),
}));

const PROJECTS = `/workspaces/${ws.own}/projects`;
let project = "";
let area = "";

const inWorkspace = (n: Name, key: string) =>
  admin(
    `UPDATE app.workspace_member SET role_id = ${role(key)} WHERE workspace_id = '${ws.own}' AND user_id = '${ids[n]}';`,
  );
const leave = (n: Name) =>
  admin(
    `DELETE FROM app.workspace_member WHERE workspace_id = '${ws.own}' AND user_id = '${ids[n]}';`,
  );
const join = (n: Name) =>
  admin(
    `INSERT INTO app.workspace_member (workspace_id, user_id, role_id) VALUES ('${ws.own}', '${ids[n]}', ${role("member")});`,
  );
const invite = async (n: Name, key: string, id = project) =>
  expect(
    await addProjectMember(actor("member"), id, {
      userId: ids[n],
      roleId: roleId(key),
    }),
  ).toEqual({ status: "added" });
const create = (n: Name, name: string, more: object = {}) =>
  ok(call(n, "POST", PROJECTS, { name, personal: true, ...more }), 201);
const newTask = (title: string, more: object = {}, id = project) =>
  ok(call("member", "POST", `/projects/${id}/tasks`, { title, ...more }), 201);
const assigneeOf = (task: string) =>
  sql(`SELECT assignee_id FROM app.task WHERE id = '${task}'`);
const versionOf = (task: string) =>
  Number(sql(`SELECT version FROM app.task WHERE id = '${task}'`));

beforeAll(async () => {
  setUp();
  openSessions();
  const created = await create("member", "Garten");
  project = created.id;
  area = created.personalAreaId as string;
});
afterAll(tearDown);

describe("creating", () => {
  it("needs no right to create projects and makes the area with it", async () => {
    expect(area).toBe(
      sql(
        `SELECT id FROM app.personal WHERE workspace_id = '${ws.own}' AND owner_id = '${ids.member}'`,
      ),
    );
    expect(await getProject(actor("member"), project)).toMatchObject({
      personalAreaId: area,
      roleName: "Verwalter",
      responsibleGroup: null,
    });
    // The rights come from the area, no membership says so.
    expect(
      sql(
        `SELECT count(*) FROM app.place_member WHERE place_id = '${project}'`,
      ),
    ).toBe("0");
    const without = randomUUID();
    admin(`INSERT INTO app.role (id, workspace_id, level, key, name) VALUES ('${without}', '${ws.own}', 'workspace', 'nur_eigene', 'Nur eigene');
INSERT INTO app.role_permission (role_id, permission) VALUES ('${without}', 'personal.use');
UPDATE app.workspace_member SET role_id = '${without}' WHERE workspace_id = '${ws.own}' AND user_id = '${ids.colleague}';`);
    expect(
      (await createOwnProject(actor("colleague"), ws.own, "Meins")).status,
    ).toBe("created");
    inWorkspace("colleague", "member");
  });

  it("is refused to a guest, and unknown to who is not in the workspace", async () => {
    const body = { name: "X", personal: true };
    expect(await status(call("guest", "POST", PROJECTS, body))).toBe(403);
    expect(await status(call("outsider", "POST", PROJECTS, body))).toBe(404);
    expect(await status(call("instance", "POST", PROJECTS, body))).toBe(404);
    expect(
      await status(call("member", "POST", PROJECTS, { ...body, name: " " })),
    ).toBe(400);
    // Groups have no role in a personal area, and only true asks for one.
    for (const more of [
      { personal: false },
      { responsibleGroup: { id: randomUUID(), roleId: randomUUID() } },
    ]) {
      expect(
        await status(call("member", "POST", PROJECTS, { ...body, ...more })),
      ).toBe(400);
    }
  });

  it("keeps its mark, which only the functions of the database set and take away", () => {
    for (const statement of [
      `UPDATE app.place SET area_id = NULL WHERE id = '${project}';`,
      `UPDATE app.place SET area_id = '${area}' WHERE id = '${team.project}';`,
    ]) {
      // Row level security leaves the runtime role no place to change.
      acting("member", statement);
      expect(() => admin(statement)).toThrow();
    }
    expect(
      sql(`SELECT area_id IS NULL FROM app.place WHERE id = '${team.project}'`),
    ).toBe("t");
    expect(sql(`SELECT area_id FROM app.place WHERE id = '${project}'`)).toBe(
      area,
    );
  });

  it("the sets and the single answers agree", () => {
    const question = PROJECT_PERMISSIONS.map(
      (permission) =>
        `SELECT '${project}'::uuid IN (SELECT app.places_with_permission('${permission}')),
       app.has_place_permission('${project}', '${permission}'),
       app.acting_account() IN (SELECT app.accounts_with_permission('${project}', '${permission}'));`,
    ).join("\n");
    for (const n of [
      "member",
      "owner",
      "admin",
      "instance",
      "colleague",
      "guest",
      "outsider",
    ] as const) {
      const expected = n === "member" ? "t|t|t" : "f|f|f";
      expect(acting(n, question).split("\n"), n).toEqual(
        PROJECT_PERMISSIONS.map(() => expected),
      );
    }
  });
});

describe("the lists", () => {
  it("tell own projects apart and leave them out of the overview", async () => {
    await invite("friend", "project_viewer");
    expect(await listOwnProjects(actor("member"), ws.own)).toMatchObject({
      own: [
        {
          id: project,
          personalAreaId: area,
          owner: { id: ids.member },
          canManage: true,
          progress: { done: 0, total: 0 },
          targetDate: null,
        },
      ],
      shared: [],
      canCreate: true,
    });
    expect(await listOwnProjects(actor("friend"), ws.own)).toMatchObject({
      own: [],
      shared: [
        {
          id: project,
          owner: { id: ids.member, name: "Konto member" },
          canEdit: false,
          canManage: false,
        },
      ],
      canCreate: true,
    });
    expect(await listOwnProjects(actor("guest"), ws.own)).toEqual({
      own: [],
      shared: [],
      canCreate: false,
    });
    expect(await listOwnProjects(actor("outsider"), ws.own)).toBeNull();

    const overview = await listProjectsPage(actor("member"), ws.own, {
      limit: 10,
      after: null,
    });
    expect(overview).toMatchObject({ items: [{ id: team.project }] });
    expect(
      (await getWorkspaceProjects(actor("member"), ws.own))!.projects.map(
        ({ id }) => id,
      ),
    ).toEqual([team.project]);
  });

  it("of the API have all of them, with a filter by the area", async () => {
    const found = async (n: Name, query = "") =>
      (
        await ok<{ data: Doc[] }>(
          call(
            n,
            "GET",
            `${PROJECTS}?fields=id,personalAreaId,members${query}`,
          ),
        )
      ).data;
    expect((await found("member")).map(({ id }) => id).sort()).toEqual(
      [project, team.project].sort(),
    );
    const names = [
      { id: ids.friend, name: "Konto friend" },
      { id: ids.member, name: "Konto member" },
    ];
    for (const n of ["member", "friend"] as const) {
      expect(await found(n, `&personalAreaId=${area}`), n).toEqual([
        { id: project, personalAreaId: area, members: names },
      ]);
    }
    expect(await found("member", "&personalAreaId=none")).toMatchObject([
      { id: team.project, personalAreaId: null },
    ]);
    expect(
      (await found("member", `&member=${ids.member}&personalAreaId=${area}`))
        .length,
    ).toBe(1);
    const counts = async (query: string) =>
      (
        await ok<{ data: object[] }>(
          call(
            "member",
            "GET",
            `/workspaces/${ws.own}/project-counts?groupBy=status${query}`,
          ),
        )
      ).data;
    expect(await counts("")).toEqual([{ value: null, count: 2 }]);
    expect(await counts("&personalAreaId=none")).toEqual([
      { value: null, count: 1 },
    ]);
  });
});

describe("invitations", () => {
  it("open the project and not the area, the other way round neither", async () => {
    expect(await status(call("friend", "GET", `/personal-areas/${area}`))).toBe(
      404,
    );
    expect(await status(call("friend", "GET", `/projects/${project}`))).toBe(
      200,
    );
    const members = await listProjectMembers(actor("friend"), project);
    if (members.status !== "ok") throw new Error(members.status);
    expect(
      members.members.map(({ userId, roleName, ownRoleId }) => [
        userId,
        roleName,
        ownRoleId !== null,
      ]),
    ).toEqual([
      [ids.friend, "Leser", true],
      [ids.member, "Verwalter", false],
    ]);
    admin(`INSERT INTO app.place_member (place_id, workspace_id, kind, user_id, role_id)
  VALUES ('${area}', '${ws.own}', 'personal', '${ids.guest}', ${role("project_viewer")});`);
    expect(await status(call("guest", "GET", `/personal-areas/${area}`))).toBe(
      200,
    );
    expect(await status(call("guest", "GET", `/projects/${project}`))).toBe(
      404,
    );
    admin(
      `DELETE FROM app.place_member WHERE place_id = '${area}' AND user_id = '${ids.guest}';`,
    );
  });

  it("give no role that manages, and take no group and no owner", async () => {
    const { roles } = (await listProjectMembers(
      actor("member"),
      project,
    )) as Extract<
      Awaited<ReturnType<typeof listProjectMembers>>,
      { status: "ok" }
    >;
    expect(roles.map(({ name }) => name)).not.toContain("Verwalter");
    const manager = roleId("project_manager");
    const add = (n: Name, id: string) =>
      addProjectMember(actor("member"), project, {
        userId: ids[n],
        roleId: id,
      });
    expect(await add("colleague", manager)).toEqual({ status: "invalid_role" });
    expect(await add("member", roleId("project_editor"))).toEqual({
      status: "already_member",
    });
    expect(
      await changeProjectMemberRole(
        actor("member"),
        project,
        ids.friend,
        manager,
      ),
    ).toEqual({ status: "invalid_role" });
    expect(
      await listGroupCandidates("project", actor("member"), project),
    ).toBeNull();
    const group = randomUUID();
    admin(
      `INSERT INTO app.account_group (id, workspace_id, name) VALUES ('${group}', '${ws.own}', 'Gruppe');`,
    );
    const refused = [
      `INSERT INTO app.place_member (place_id, workspace_id, kind, user_id, role_id) VALUES ('${project}', '${ws.own}', 'project', '${ids.colleague}', ${role("project_manager")});`,
      `INSERT INTO app.place_member (place_id, workspace_id, kind, user_id, role_id) VALUES ('${project}', '${ws.own}', 'project', '${ids.member}', ${role("project_viewer")});`,
      `INSERT INTO app.place_group (place_id, workspace_id, kind, group_id, role_id) VALUES ('${project}', '${ws.own}', 'project', '${group}', ${role("project_viewer")});`,
    ];
    for (const statement of refused) {
      expect(() => admin(statement), statement).toThrow();
    }
  });

  it("make somebody edit and take tasks like in any project, until they end", async () => {
    expect(
      await changeProjectMemberRole(
        actor("member"),
        project,
        ids.friend,
        roleId("project_editor"),
      ),
    ).toEqual({ status: "changed" });
    const task = await newTask("Hecke", { assignee: ids.friend });
    expect(
      await ok(call("friend", "GET", `/next-task?project=${project}`)),
    ).toMatchObject({ task: { id: task.id } });
    const details = await changeProject(actor("member"), project, {
      version: (await getProject(actor("member"), project))!.version,
      leadId: ids.friend,
      targetDate: "2030-01-01",
    });
    expect(details).toMatchObject({
      status: "changed",
      project: { lead: { id: ids.friend } },
    });
    expect(
      await removeProjectMember(actor("member"), project, ids.friend),
    ).toEqual({ status: "removed" });
    expect(assigneeOf(task.id)).toBe("");
    expect(await getProject(actor("friend"), project)).toBeNull();
    expect((await getProject(actor("member"), project))!.lead).toBeNull();
  });
});

describe("my tasks", () => {
  it("are those of the team and the own ones together", async () => {
    const own = await newTask("Rasen", { assignee: ids.member });
    const shared = await newTask(
      "Bericht",
      { assignee: ids.member },
      team.project,
    );
    const { data } = await ok<{ data: Doc[] }>(
      call(
        "member",
        "GET",
        `/workspaces/${ws.own}/tasks?assignee=${ids.member}&limit=100`,
      ),
    );
    expect(data.map(({ id }) => id)).toEqual(
      expect.arrayContaining([own.id, shared.id]),
    );
    const setup = await getMyTaskSetup(actor("member"), ws.own);
    expect(
      setup!.projects.map(({ id, personalAreaId }) => [id, personalAreaId]),
    ).toEqual([
      [project, area],
      [team.project, null],
    ]);
  });
});

describe("without the right to have one", () => {
  it("everybody only reads, nobody holds a task, and it all comes back", async () => {
    await invite("friend", "project_editor");
    const mine = await newTask("Beet", { assignee: ids.member });
    const theirs = await newTask("Zaun", { assignee: ids.friend });
    const both = await newTask("Beides", { assignee: ids.member });
    await ok(
      call("member", "PUT", `/tasks/${both.id}/projects/${team.project}`, {
        version: versionOf(both.id),
      }),
    );
    await ok(call("friend", "POST", `/tasks/${theirs.id}/claim`, {}), 201);
    inWorkspace("member", "guest");
    expect([mine, theirs].map(({ id }) => assigneeOf(id))).toEqual(["", ""]);
    // An editor of the project of the team keeps the one that is there as well.
    expect(assigneeOf(both.id)).toBe(ids.member);
    for (const n of ["member", "friend"] as const) {
      expect(await status(call(n, "GET", `/projects/${project}`)), n).toBe(200);
      expect(await status(call(n, "GET", `/tasks/${mine.id}`)), n).toBe(200);
      expect(
        await status(
          call(n, "POST", `/projects/${project}/tasks`, { title: "Zu spät" }),
        ),
        n,
      ).toBe(403);
      expect(
        await ok(call(n, "GET", `/next-task?project=${project}`)),
        n,
      ).toEqual({ task: null, instructions: [] });
    }
    expect(
      await addProjectMember(actor("member"), project, {
        userId: ids.colleague,
        roleId: roleId("project_viewer"),
      }),
    ).toEqual({ status: "forbidden" });
    expect(
      (await createOwnProject(actor("member"), ws.own, "Neu")).status,
    ).toBe("forbidden");
    inWorkspace("member", "member");
    await newTask("Wieder da");
    expect(
      sql(
        `SELECT count(*) FROM app.task_history WHERE task_id = '${mine.id}' AND field = 'assignee' AND new_value IS NULL`,
      ),
    ).toBe("1");
  });

  it("who leaves the workspace finds everything on return", async () => {
    const task = await newTask("Bleibt", { assignee: ids.friend });
    leave("member");
    expect(await status(call("member", "GET", `/projects/${project}`))).toBe(
      404,
    );
    expect(await getProject(actor("friend"), project)).toBeNull();
    expect(assigneeOf(task.id)).toBe("");
    join("member");
    expect(await getProject(actor("friend"), project)).toBeNull();
    expect(await ok(call("member", "GET", `/tasks/${task.id}`))).toMatchObject({
      title: "Bleibt",
    });
    admin(`INSERT INTO app.place_member (place_id, workspace_id, kind, user_id, role_id) VALUES
  ('${team.project}', '${ws.own}', 'project', '${ids.member}', ${role("project_editor")});`);
  });

  it("an invitation ends with the membership of the invited", async () => {
    await invite("friend", "project_editor");
    const task = await newTask("Von friend", { assignee: ids.friend });
    leave("friend");
    expect(assigneeOf(task.id)).toBe("");
    expect(
      sql(
        `SELECT count(*) FROM app.place_member WHERE place_id = '${project}'`,
      ),
    ).toBe("0");
    join("friend");
    expect(await getProject(actor("friend"), project)).toBeNull();
    const changes = await listChanges(actor("friend"), ws.own, {
      after: 0,
      limit: 1000,
    });
    if (changes.status !== "ok") throw new Error(changes.status);
    expect(
      changes.items.filter(({ type }) => type === "task"),
      "nothing of it is left",
    ).toEqual([]);
  });
});

describe("tokens", () => {
  const made = async (
    choice: Partial<Parameters<typeof createApiToken>[1]>,
  ) => {
    const result = await createApiToken(as("member"), {
      name: "Agent",
      readOnly: false,
      workspaceIds: [],
      projectIds: [],
      teamspaceIds: [],
      baseIds: [],
      allWorkspaces: !Object.keys(choice).some((key) => key.endsWith("Ids")),
      ...choice,
    });
    return result.status === "created"
      ? { token: result.token }
      : result.status;
  };
  const reaches = async (token: { token: string } | string) => {
    if (typeof token === "string") throw new Error(token);
    return Promise.all(
      [
        `/projects/${project}`,
        `/personal-areas/${area}`,
        `/projects/${team.project}`,
      ].map((path) => status(call(token, "GET", path))),
    );
  };

  it("choose own projects one by one", async () => {
    const options = await listScopeOptions(as("member"));
    if (options.status !== "ok") throw new Error(options.status);
    const offered = options.workspaces[0]!.projects;
    expect(offered.find(({ id }) => id === project)).toMatchObject({
      personal: true,
    });
    expect(offered.find(({ id }) => id === team.project)).toMatchObject({
      personal: false,
    });
    expect(await reaches(await made({ projectIds: [project] }))).toEqual([
      200, 404, 404,
    ]);
    // The area alone is its pages and files.
    expect(await reaches(await made({ personalIds: [area] }))).toEqual([
      404, 200, 404,
    ]);
    expect(await reaches(await made({ workspaceIds: [ws.own] }))).toEqual([
      200, 200, 200,
    ]);
    const theirs = await listScopeOptions(as("owner"));
    expect(JSON.stringify(theirs)).not.toContain(project);
  });

  it("leave them out with the areas, later ones too, and make none", async () => {
    const token = await made({ excludesPersonal: true });
    if (typeof token === "string") throw new Error(token);
    expect(await reaches(token)).toEqual([404, 404, 200]);
    const later = await create("member", "Später");
    expect(await status(call(token, "GET", `/projects/${later.id}`))).toBe(404);
    expect(
      (await ok<{ data: Doc[] }>(call(token, "GET", `${PROJECTS}?fields=id`)))
        .data,
    ).toEqual([{ id: team.project }]);
    const body = { name: "Vom Agenten", personal: true };
    expect(await status(call(token, "POST", PROJECTS, body))).toBe(403);
    expect(await made({ excludesPersonal: true, projectIds: [project] })).toBe(
      "invalid_scope",
    );
    expect(await status(call("member", "POST", PROJECTS, body))).toBe(201);
  });
});

describe("a task in the team as well", () => {
  it("names before who sees it then, owners of the workspace too", async () => {
    const task = await newTask("Teilen");
    const preview = await previewSharing(
      actor("member"),
      task.id,
      team.project,
    );
    if (preview.status !== "add") throw new Error(preview.status);
    const names = [
      ["Konto admin", "Leser"],
      ["Konto colleague", "Bearbeiter"],
      [
        "Konto owner",
        sql(`SELECT name FROM app.role WHERE id = ${role("owner")}`),
      ],
    ];
    expect(
      preview.newReaders.map(({ name, roleName }) => [name, roleName]),
    ).toEqual(names);
    const move = await previewProjectMove(actor("member"), task.id, {
      from: project,
      to: team.project,
    });
    if (move.status !== "ok") throw new Error(move.status);
    expect(
      move.newReaders.map(({ name, roleName }) => [name, roleName]),
    ).toEqual(names);
    // The other way round it is one that nobody new sees.
    const taken = await newTask("Holen", {}, team.project);
    expect(
      await previewSharing(actor("member"), taken.id, project),
    ).toMatchObject({ status: "add", newReaders: [] });
    expect(
      await previewProjectMove(actor("member"), taken.id, {
        from: team.project,
        to: project,
      }),
    ).toMatchObject({ status: "ok", newReaders: [], losesAccess: true });
  });

  it("counts for the version only where the team notices", async () => {
    const task = await newTask("Zählt", {}, team.project);
    await ok(
      call("member", "PUT", `/tasks/${task.id}/projects/${project}`, {
        version: task.version,
      }),
    );
    expect(versionOf(task.id)).toBe(task.version);
    const out = await moveTaskToProject(actor("member"), task.id, {
      from: team.project,
      to: project,
      version: task.version,
    });
    expect(out).toMatchObject({
      status: "moved",
      task: { version: task.version + 1, projects: [{ id: project }] },
    });
    // For the team it is gone.
    expect(await status(call("owner", "GET", `/tasks/${task.id}`))).toBe(404);
    if (out.status !== "moved") throw new Error(out.status);
    const back = await moveTaskToProject(actor("member"), task.id, out.undo);
    expect(back).toMatchObject({ status: "moved" });
    expect(versionOf(task.id)).toBe(task.version + 2);
    // Where it stood in the private project is not told.
    const { data } = await ok<{ data: { field: string; hidden: boolean }[] }>(
      call("owner", "GET", `/tasks/${task.id}/history?limit=100`),
    );
    expect(data.filter(({ hidden }) => hidden)).toEqual([]);
  });

  it("is nobody's when it comes into the team and the assignee may not edit there", async () => {
    await invite("friend", "project_editor");
    const task = await newTask("Zuständig", { assignee: ids.friend });
    const own = await newTask("Auch in zweien", { assignee: ids.member });
    const look = (id: string) =>
      previewSharing(actor("member"), id, team.project);
    expect(await look(task.id)).toMatchObject({
      status: "add",
      releasesAssignee: true,
      personalAndTeam: true,
    });
    expect(await look(own.id)).toMatchObject({ releasesAssignee: false });
    for (const { id, version } of [task, own]) {
      await ok(
        call("member", "PUT", `/tasks/${id}/projects/${team.project}`, {
          version,
        }),
      );
      // The loss counts along with the project.
      expect(versionOf(id)).toBe(version + 1);
    }
    expect(assigneeOf(task.id)).toBe("");
    expect(assigneeOf(own.id)).toBe(ids.member);
    expect(await status(call("friend", "GET", `/tasks/${task.id}`))).toBe(404);

    // The other way round: the private project gives rights again, and says so before.
    const left = await previewSharing(actor("member"), task.id, team.project);
    if (left.status !== "remove") throw new Error(left.status);
    expect(left.personalAndTeam).toBe(true);
    expect(left.newReaders).toMatchObject([
      { id: ids.friend, roleName: "Bearbeiter" },
    ]);
    // Nobody who does not see the private project learns of it.
    expect(
      await previewSharing(actor("colleague"), task.id, team.project),
    ).toEqual({ status: "last_project" });
    await ok(
      call(
        "member",
        "DELETE",
        `/tasks/${task.id}/projects/${team.project}`,
        undefined,
        { "If-Match": String(versionOf(task.id)) },
      ),
    );
    expect(await status(call("friend", "GET", `/tasks/${task.id}`))).toBe(200);
  });

  it("is nobody's when the way of the team ends, whatever the private project allows", async () => {
    await invite("colleague", "project_editor");
    const both = await newTask("Nur noch privat", {}, team.project);
    await ok(
      call("member", "PUT", `/tasks/${both.id}/projects/${project}`, {
        version: both.version,
      }),
    );
    await ok(
      call("member", "PATCH", `/tasks/${both.id}`, {
        version: versionOf(both.id),
        assignee: ids.colleague,
      }),
    );
    const own = await newTask("Bleibt", { assignee: ids.colleague });
    await ok(call("colleague", "POST", `/tasks/${both.id}/claim`, {}), 201);
    await ok(call("colleague", "POST", `/tasks/${own.id}/claim`, {}), 201);
    const { nextCursor } = await ok<{ nextCursor: string }>(
      call("owner", "GET", `/workspaces/${ws.own}/changes`),
    );
    expect(
      await removeProjectMember(actor("owner"), team.project, ids.colleague),
    ).toEqual({ status: "removed" });
    expect(
      await ok(
        call(
          "owner",
          "GET",
          `/tasks/${both.id}?fields=assignee,claim,hiddenProjects`,
        ),
      ),
    ).toMatchObject({ assignee: null, claim: null, hiddenProjects: 0 });
    const claims = (id: string) =>
      sql(`SELECT count(*) FROM app.task_claim WHERE task_id = '${id}'`);
    // The worker removes it, with an entry of its own after that of the assignee.
    await waitFor(
      async () => claims(both.id),
      (count) => count === "0",
      30_000,
      200,
    );
    expect(claims(both.id)).toBe("0");
    const { data } = await ok<{ data: { type: string; id: string }[] }>(
      call("owner", "GET", `/workspaces/${ws.own}/changes?after=${nextCursor}`),
    );
    expect(
      data.filter(({ type, id }) => type === "task" && id === both.id),
    ).toHaveLength(2);
    // What lies in the private project alone is as before.
    expect(assigneeOf(own.id)).toBe(ids.colleague);
    expect(claims(own.id)).toBe("1");
    expect(await status(call("colleague", "GET", `/tasks/${both.id}`))).toBe(
      404,
    );

    // The other way round the project of the team keeps it.
    expect(
      await addProjectMember(actor("owner"), team.project, {
        userId: ids.colleague,
        roleId: roleId("project_editor"),
      }),
    ).toEqual({ status: "added" });
    await ok(
      call("member", "PATCH", `/tasks/${both.id}`, {
        version: versionOf(both.id),
        assignee: ids.colleague,
      }),
    );
    expect(
      await removeProjectMember(actor("member"), project, ids.colleague),
    ).toEqual({ status: "removed" });
    expect(assigneeOf(both.id)).toBe(ids.colleague);
    expect(assigneeOf(own.id)).toBe("");
  });

  it("restored elsewhere stays in the private project without a word", async () => {
    const task = await newTask("Zurück", {}, team.project);
    await ok(
      call("member", "PUT", `/tasks/${task.id}/projects/${project}`, {
        version: task.version,
      }),
    );
    await ok(
      call("colleague", "DELETE", `/tasks/${task.id}`, undefined, {
        "If-Match": String(versionOf(task.id)),
      }),
    );
    const restored = await ok(
      call("colleague", "POST", `/tasks/${task.id}/restore`, {
        version: versionOf(task.id),
        projectId: team.project,
      }),
    );
    expect(restored).toMatchObject({
      projects: [{ id: team.project }],
      hiddenProjects: 0,
    });
    expect(
      sql(`SELECT count(*) FROM app.task_project WHERE task_id = '${task.id}'`),
    ).toBe("2");
  });
});

describe("converting a field of the workspace", () => {
  const field = randomUUID();
  const path = `/workspaces/${ws.own}/fields/${field}/conversion`;
  type Preview = {
    state: string;
    values: { total: number; hidden: number; notConvertible: number };
    newOptions: { total: number; unnamed: number; names: string[] };
    defaults: { total: number; hidden: number };
    withoutHistory: boolean;
  };
  const preview = (type: string) =>
    ok<Preview>(call("owner", "GET", `${path}?type=${type}`));
  const valueOf = (task: string) =>
    ok<{ customFields: Record<string, unknown> }>(
      call("member", "GET", `/tasks/${task}?fields=customFields`),
    ).then(({ customFields }) => customFields[field] ?? null);

  it("takes private values along and names, counts and refuses nothing for them", async () => {
    admin(`INSERT INTO app.auth_two_factor (secret, backup_codes, user_id, verified) VALUES ('s', 'b', '${ids.owner}', true);
UPDATE app.auth_user SET two_factor_enabled = true WHERE id = '${ids.owner}';
INSERT INTO app.field_definition (id, workspace_id, name, type) VALUES ('${field}', '${ws.own}', 'Ort', 'text');
INSERT INTO app.project_field (workspace_id, project_id, definition_id, target, position) VALUES ('${ws.own}', '${team.project}', '${field}', 'task', 1);`);
    const open = await newTask(
      "Offen",
      { customFields: { [field]: "Halle" } },
      team.project,
    );
    const before = await preview("single_select");
    expect(before).toMatchObject({
      values: { total: 1, hidden: 0 },
      newOptions: { total: 1, unnamed: 0, names: ["Halle"] },
    });

    await ok(
      call("member", "POST", `/projects/${project}/fields`, {
        fieldId: field,
        target: "task",
        defaultValue: "Geheimversteck",
      }),
      201,
    );
    const known = await newTask("Bekannt", {
      customFields: { [field]: "Halle" },
    });
    const unknown = await newTask("Unbekannt", {
      customFields: { [field]: "Dachboden" },
    });
    const after = await preview("single_select");
    // Even its state, so that nobody sees that something happened.
    expect(after).toEqual(before);

    const { version } = await ok(call("member", "GET", `/tasks/${unknown.id}`));
    const converted = await ok<{ converted: number; emptied: number }>(
      call("owner", "POST", path, {
        type: "single_select",
        state: before.state,
      }),
    );
    expect(converted).toMatchObject({ converted: 1, emptied: 0 });
    const options = await ok<{ data: Doc[] }>(
      call("owner", "GET", `/workspaces/${ws.own}/fields/${field}/options`),
    );
    expect(options.data).toMatchObject([{ name: "Halle" }]);
    const hall = options.data[0]!.id;
    expect(await valueOf(open.id)).toBe(hall);
    expect(await valueOf(known.id)).toBe(hall);
    // An option would have shown everybody the text: empty, and the history of the task has it.
    expect(await valueOf(unknown.id)).toBeNull();
    expect(versionOf(unknown.id)).toBe(version + 1);
    const { data } = await ok<{ data: object[] }>(
      call("member", "GET", `/tasks/${unknown.id}/history?limit=100`),
    );
    expect(data).toContainEqual(
      expect.objectContaining({
        field: `customFields.${field}`,
        oldValue: "Dachboden",
        newValue: null,
      }),
    );
    expect(
      sql(
        `SELECT default_value IS NULL FROM app.project_field WHERE project_id = '${project}' AND definition_id = '${field}'`,
      ),
    ).toBe("t");
  });

  it("shows the value to the team once a project of it uses the field", async () => {
    const other = randomUUID();
    admin(
      `INSERT INTO app.field_definition (id, workspace_id, name, type) VALUES ('${other}', '${ws.own}', 'Preis', 'number');`,
    );
    await ok(
      call("member", "POST", `/projects/${project}/fields`, {
        fieldId: other,
        target: "task",
      }),
      201,
    );
    const task = await newTask("Preis", { customFields: { [other]: 5 } });
    await ok(
      call("member", "PUT", `/tasks/${task.id}/projects/${team.project}`, {
        version: task.version,
      }),
    );
    const seen = () =>
      ok<{ customFields: object }>(
        call("owner", "GET", `/tasks/${task.id}?fields=customFields`),
      ).then(({ customFields }) => customFields);
    expect(await seen()).toEqual({});
    admin(
      `INSERT INTO app.project_field (workspace_id, project_id, definition_id, target, position) VALUES ('${ws.own}', '${team.project}', '${other}', 'task', 2);`,
    );
    expect(await seen()).toEqual({ [other]: 5 });
  });
});

describe("webhooks and export", () => {
  it("work for the owner of the project like in any other", async () => {
    const page = await ok(
      call(
        "member",
        "POST",
        `/projects/${project}/pages`,
        newPage("Notiz", "Text"),
      ),
      201,
    );
    expect(page.id).toBeTruthy();
    for (const [n, code] of [
      ["member", 200],
      ["owner", 404],
    ] as const) {
      expect(
        await status(call(n, "GET", `/projects/${project}/export/tasks`)),
        n,
      ).toBe(code);
      expect(
        await status(call(n, "GET", `/projects/${project}/export/pages`)),
        n,
      ).toBe(code);
    }
    const webhook = randomUUID();
    admin(`INSERT INTO app.webhook (id, workspace_id, project_id, account_id, url, events, secret)
  VALUES ('${webhook}', '${ws.own}', '${project}', '${ids.member}', 'https://example.invalid/', '{task.created}', 'x');`);
    await newTask("Ereignis");
    expect(
      Number(
        sql(
          `SELECT count(*) FROM app.webhook_delivery WHERE webhook_id = '${webhook}'`,
        ),
      ),
    ).toBeGreaterThan(0);
  });
});

describe("the account of the owner", () => {
  it("can be deleted, and the invited lose the project", async () => {
    const created = await createOwnProject(actor("admin"), ws.own, "Nachlass");
    if (created.status !== "created") throw new Error(created.status);
    const { id } = created.project;
    expect(
      await addProjectMember(actor("admin"), id, {
        userId: ids.colleague,
        roleId: roleId("project_editor"),
      }),
    ).toEqual({ status: "added" });
    const task = await ok(
      call("colleague", "POST", `/projects/${id}/tasks`, {
        title: "Offen",
        assignee: ids.colleague,
      }),
      201,
    );
    expect(await deleteAccount(as("instance"), ids.admin)).toMatchObject({
      status: "deleted",
    });
    expect(assigneeOf(task.id)).toBe("");
    expect(await listOwnProjects(actor("colleague"), ws.own)).toMatchObject({
      shared: [],
    });
    expect(await getProject(actor("owner"), id)).toBeNull();
  });
});

describe("deleting the workspace", () => {
  it("takes the projects of its members along", () => {
    const gone = randomUUID();
    const own = randomUUID();
    admin(`INSERT INTO app.workspace (id, name) VALUES ('${gone}', 'Weg ${gone}');
INSERT INTO app.workspace_member (workspace_id, user_id, role_id) VALUES ('${gone}', '${ids.owner}', ${role("owner")});
BEGIN;
SELECT set_config('buketz.acting_account', '${ids.owner}', true);
SELECT app.create_own_project('${gone}', '${own}', 'Weg');
COMMIT;`);
    expect(
      sql(`SELECT count(*) FROM app.place WHERE workspace_id = '${gone}'`),
    ).toBe("2");
    admin(`DELETE FROM app.workspace WHERE id = '${gone}';`);
    expect(
      sql(`SELECT count(*) FROM app.place WHERE workspace_id = '${gone}'`),
    ).toBe("0");
  });
});
