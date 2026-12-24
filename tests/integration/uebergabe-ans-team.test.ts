import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { openPersonal } from "@/lib/personal";
import {
  addProjectMember,
  createOwnProject,
  findHandoverCandidate,
  handOverProjects,
  previewProjectHandover,
  removeProjectMember,
  type HandoverChoice,
  type HandoverPreview,
} from "@/lib/projects";
import { sharePageWithAccount } from "@/lib/shares";
import { listChanges } from "@/lib/sync";
import {
  actor,
  admin,
  call,
  ids,
  newPage,
  ok,
  role,
  roleId,
  setUp,
  sql,
  status,
  tearDown,
  team,
  tokens,
  ws,
  type Doc,
  type Name,
} from "./persoenlicher-bereich-daten";
import { filesScanned } from "./stack";

// Pages and projects of a personal area go to the team with everything in them. Pages move over the API,
// projects with the operations against the runtime role through psql-db.ts, as no token hands one over.
vi.mock("@/lib/db", async () => import("./psql-db"));

const group = randomUUID();
/** May have a personal area and create nothing for the team. */
const personalOnly = randomUUID();
/** A project of the team in which the member only reads. */
const readOnly = randomUUID();
const everybody = [
  "member",
  "friend",
  "colleague",
  "owner",
  "admin",
  "guest",
  "outsider",
  "instance",
] as const;
let area = "";

type Reader = { id: string };
const namesOf = (readers: Reader[]): Name[] =>
  everybody.filter((n) => readers.some(({ id }) => id === ids[n]));
const list = (values: string[]) => values.map((id) => `'${id}'`).join(",");
const placeOf = (table: "page" | "file", id: string) =>
  sql(`SELECT place_id FROM app.${table} WHERE id = '${id}'`);
const areaOf = (project: string) =>
  sql(`SELECT area_id FROM app.place WHERE id = '${project}'`);
const versionOf = (table: "task" | "page" | "project", id: string) =>
  Number(sql(`SELECT version FROM app.${table} WHERE id = '${id}'`));
const position = () =>
  Number(
    sql(
      `SELECT last_seq FROM app.change_head WHERE workspace_id = '${ws.own}'`,
    ),
  );
/** Those who get the object with their own token. */
async function readersOf(path: string): Promise<Name[]> {
  const readers: Name[] = [];
  for (const n of everybody) {
    if ((await status(call(n, "GET", path))) === 200) readers.push(n);
  }
  return readers;
}
const upload = (at: string, name: string) =>
  ok(call("member", "POST", `/${at}/files?name=${name}`, name), 201);
const create = (at: string, title: string, content = "", parentId?: string) =>
  ok(
    call("member", "POST", `/${at}/pages`, {
      ...newPage(title, content),
      parentId,
    }),
    201,
  );
/** Another version of title and content each. */
async function rework(page: Doc): Promise<void> {
  await ok(
    call("member", "PATCH", `/pages/${page.id}`, {
      version: versionOf("page", page.id),
      title: `${String(page.title)} neu`,
    }),
  );
}
/** The rows with everything but what the change is about. */
const rows = (table: string, condition: string, without: string[] = []) =>
  sql(
    `SELECT count(*) || ' ' || COALESCE(md5(string_agg(x.row, '|' ORDER BY x.row)), '')
       FROM (SELECT (to_jsonb(t) - ARRAY[${list(without)}]::text[])::text AS row FROM app.${table} t WHERE ${condition}) x`,
  );
/** All that pages and files consist of. */
const contentsOf = (pages: string[], files: string[]) => {
  const ofPages = `page_id IN (${list(pages)})`;
  return {
    pages: rows("page", `id IN (${list(pages)})`, [
      "place_id",
      "parent_id",
      "position",
      "updated_at",
    ]),
    versions: rows("page_version", ofPages, ["place_id"]),
    changes: rows("page_change", ofPages, ["place_id"]),
    files: sql(
      `SELECT string_agg(id || name || version, ',' ORDER BY id) FROM app.file WHERE id IN (${list(files)})`,
    ),
    fileVersions: sql(
      `SELECT string_agg(file_id || ':' || number || storage_key, ',' ORDER BY file_id, number) FROM app.file_version WHERE file_id IN (${list(files)})`,
    ),
  };
};
/** What is stored of private projects, for the whole workspace, has to fit the places. */
function expectNothingLeftBehind(): void {
  expect(
    sql(`SELECT count(*) FROM app.task_project tp JOIN app.place pl ON pl.id = tp.project_id
  WHERE tp.workspace_id = '${ws.own}' AND tp.grants <> (pl.area_id IS NULL OR NOT EXISTS (
    SELECT 1 FROM app.task_project o JOIN app.place p ON p.id = o.project_id
     WHERE o.task_id = tp.task_id AND p.area_id IS NULL))`),
  ).toBe("0");
  expect(
    sql(`SELECT count(*) FROM app.field_value v JOIN app.place pl ON pl.id = ANY (v.private_in)
  WHERE v.workspace_id = '${ws.own}' AND pl.area_id IS NULL
    AND EXISTS (SELECT 1 FROM app.task_project tp WHERE tp.task_id = v.task_id AND tp.project_id = pl.id)`),
  ).toBe("0");
  expect(
    sql(`SELECT count(*) FROM app.search_entry e
  WHERE e.workspace_id = '${ws.own}' AND e.kind IN ('task', 'comment')
    AND ARRAY(SELECT unnest(e.place_id || COALESCE(e.more_place_ids, '{}')) ORDER BY 1) <> ARRAY(
      SELECT tp.project_id FROM app.task_project tp
       WHERE tp.grants AND tp.task_id = CASE e.kind WHEN 'task' THEN e.object_id ELSE e.parent_id END ORDER BY 1)`),
  ).toBe("0");
}

async function newProject(name: string, who: Name = "member"): Promise<string> {
  const made = await createOwnProject(actor(who), ws.own, name);
  if (made.status !== "created") throw new Error(made.status);
  return made.project.id;
}
async function invite(project: string, n: Name, key: string, by: Name) {
  expect(
    await addProjectMember(actor(by), project, {
      userId: ids[n],
      roleId: roleId(key),
    }),
  ).toEqual({ status: "added" });
}
const newTask = (project: string, title: string, more: object = {}) =>
  ok(
    call("member", "POST", `/projects/${project}/tasks`, { title, ...more }),
    201,
  );
const share = (n: Name, task: string, into: string) =>
  ok(
    call(n, "PUT", `/tasks/${task}/projects/${into}`, {
      version: versionOf("task", task),
    }),
  );
const to = (...managers: Name[]): HandoverChoice => ({
  managerIds: managers.map((n) => ids[n]),
});
const handOver = (projects: string[], choice: HandoverChoice, who: Name) =>
  handOverProjects(
    actor(who),
    ws.own,
    projects.map((id) => ({ id, version: versionOf("project", id) })),
    choice,
  );
async function preview(
  projects: string[],
  choice: HandoverChoice,
  who: Name = "member",
): Promise<Extract<HandoverPreview, { status: "ok" }>> {
  const result = await previewProjectHandover(
    actor(who),
    ws.own,
    projects,
    choice,
  );
  if (result.status !== "ok") throw new Error(JSON.stringify(result));
  return result;
}
async function told(n: Name, after: number) {
  const changes = await listChanges(actor(n), ws.own, { after, limit: 1000 });
  if (changes.status !== "ok") throw new Error(changes.status);
  return changes.items.map(({ kind, type, id, projectId }) => ({
    kind,
    type,
    id,
    projectId,
  }));
}

beforeAll(async () => {
  setUp();
  admin(`INSERT INTO app.role (id, workspace_id, key, name, level) VALUES ('${personalOnly}', '${ws.own}', 'nur_eigenes', 'Nur Eigenes', 'workspace');
INSERT INTO app.role_permission (role_id, permission) VALUES ('${personalOnly}', 'personal.use');
INSERT INTO app.project (id, workspace_id, name) VALUES ('${readOnly}', '${ws.own}', 'Nur lesen');
INSERT INTO app.place_member (place_id, workspace_id, kind, user_id, role_id) VALUES
  ('${readOnly}', '${ws.own}', 'project', '${ids.colleague}', ${role("project_manager")}),
  ('${readOnly}', '${ws.own}', 'project', '${ids.member}', ${role("project_viewer")});
INSERT INTO app.account_group (id, workspace_id, name) VALUES ('${group}', '${ws.own}', 'Redaktion');
INSERT INTO app.account_group_member (group_id, workspace_id, user_id, lead) VALUES
  ('${group}', '${ws.own}', '${ids.member}', false), ('${group}', '${ws.own}', '${ids.admin}', true);`);
  const opened = await openPersonal(actor("member"), ws.own);
  if (opened.status !== "open") throw new Error(opened.status);
  area = opened.personal.id;
}, 120_000);

afterAll(tearDown);

describe("pages", () => {
  type Preview = {
    pages: number;
    newReaders: Reader[];
    losingReaders: Reader[];
    newHistoryReaders: Reader[];
    files: { taken: number; left: { id: string }[]; leftHidden: number };
    endingShares: { total: number };
  };
  const moveMany = (pages: string[], target: object) =>
    call("member", "POST", "/pages/move", {
      pages: pages.map((id) => ({ id, version: versionOf("page", id) })),
      ...target,
    });
  const previewMany = (pages: string[], target: object) =>
    call("member", "POST", "/pages/move/preview", { pages, ...target });

  it.each([
    ["a teamspace", () => ({ teamspaceId: team.teamspace })],
    ["a project", () => ({ projectId: team.project })],
  ])(
    "go to %s together, with all that is in them",
    async (_, target) => {
      const at = `personal-areas/${area}`;
      const file = await upload(at, "gemeinsam.txt");
      await filesScanned(ws.own);
      const shown = `Text\n\n::file[x]{file="${file.id}"}`;
      const first = await create(at, "Erste", shown);
      const below = await create(at, "Darunter", "Tief", first.id);
      const second = await create(at, "Zweite", shown);
      for (const page of [first, below, second]) await rework(page);
      const shared = await sharePageWithAccount(
        actor("member"),
        first.id,
        ids.friend,
        { roleId: roleId("project_viewer"), subpages: false },
      );
      expect(shared.status).toBe("shared");

      const pages = [first.id, below.id, second.id];
      const before = contentsOf(pages, [file.id]);
      expect(await readersOf(`/pages/${first.id}`)).toEqual(["member"]);
      // The one below counts with the upper one.
      const expected = await ok<Preview>(previewMany(pages, target()));
      expect(expected).toMatchObject({
        pages: 3,
        losingReaders: [],
        files: { taken: 1, left: [], leftHidden: 0 },
        endingShares: { total: 1 },
      });
      const gained = ["colleague", "owner", "admin"];
      expect(namesOf(expected.newReaders)).toEqual(gained);
      // A viewer sees no earlier versions.
      expect(namesOf(expected.newHistoryReaders)).toEqual([
        "colleague",
        "owner",
      ]);
      // The preview of a single page says the same.
      const single = await ok<Preview>(
        call(
          "member",
          "GET",
          `/pages/${second.id}/place/preview?${new URLSearchParams(target())}`,
        ),
      );
      expect(namesOf(single.newHistoryReaders)).toEqual(["colleague", "owner"]);

      expect(await ok(moveMany(pages, target()))).toMatchObject({
        pages: [first.id, second.id],
        total: 3,
        files: { taken: 1, left: [] },
      });
      expect(contentsOf(pages, [file.id])).toEqual(before);
      const [placeId] = Object.values(target());
      for (const id of pages) expect(placeOf("page", id)).toBe(placeId);
      expect(placeOf("file", file.id)).toBe(placeId);
      expect(
        sql(`SELECT parent_id FROM app.page WHERE id = '${below.id}'`),
      ).toBe(first.id);
      expect(
        sql(
          `SELECT string_agg(title, ',' ORDER BY position) FROM app.page WHERE id IN (${list([first.id, second.id])})`,
        ),
      ).toBe("Erste neu,Zweite neu");
      for (const id of pages) {
        expect(await readersOf(`/pages/${id}`)).toEqual(["member", ...gained]);
        const versions = [];
        for (const n of ["member", ...gained] as Name[]) {
          if ((await status(call(n, "GET", `/pages/${id}/versions`))) === 200) {
            versions.push(n);
          }
        }
        expect(versions).toEqual(["member", "colleague", "owner"]);
      }
      expect(
        await status(call("friend", "GET", `/shared-pages/${first.id}`)),
      ).toBe(404);
    },
    120_000,
  );

  it("change nothing when one of them or the target refuses", async () => {
    const at = `personal-areas/${area}`;
    const own = await create(at, "Bleibt");
    const foreign = await ok(
      call("colleague", "POST", `/projects/${readOnly}/pages`, newPage("Fest")),
      201,
    );
    const unknown = randomUUID();
    const target = { teamspaceId: team.teamspace };
    const pages = [own.id, foreign.id, unknown];
    const refused = [
      { id: foreign.id, code: "forbidden" },
      { id: unknown, code: "not_found" },
    ];
    expect(await ok(previewMany(pages, target), 409)).toMatchObject({
      error: { code: "items_refused", refused },
    });
    expect(
      await ok(
        call("member", "POST", "/pages/move", {
          pages: pages.map((id) => ({ id, version: 1 })),
          ...target,
        }),
        409,
      ),
    ).toMatchObject({ error: { code: "items_refused", refused } });
    expect(
      await ok(
        call("member", "POST", "/pages/move", {
          pages: [{ id: own.id, version: 7 }],
          ...target,
        }),
        409,
      ),
    ).toMatchObject({
      error: {
        refused: [{ id: own.id, code: "version_conflict", currentVersion: 1 }],
      },
    });
    // The member only reads there.
    for (const attempt of [previewMany, moveMany]) {
      expect(await status(attempt([own.id], { projectId: readOnly }))).toBe(
        403,
      );
    }
    expect(placeOf("page", own.id)).toBe(area);
  });
});

describe("a project", () => {
  it("goes to the team with everything, and the preview tells who sees it", async () => {
    const project = await newProject("Aus der Schublade");
    await invite(project, "friend", "project_editor", "member");
    const at = `projects/${project}`;
    const file = await upload(at, "plan.txt");
    const page = await create(at, "Plan", "Inhalt");
    const below = await create(at, "Details", "Mehr", page.id);
    await rework(page);
    const task = await newTask(project, "Schritt", { assignee: ids.friend });
    const parent = await newTask(project, "Ganzes");
    await ok(
      call("member", "PUT", `/tasks/${task.id}/parent`, {
        parent: parent.id,
        version: versionOf("task", task.id),
      }),
    );
    await ok(
      call("friend", "POST", `/tasks/${task.id}/comments`, { body: "Los" }),
      201,
    );
    await filesScanned(ws.own);
    const shared = await sharePageWithAccount(
      actor("member"),
      page.id,
      ids.guest,
      { roleId: roleId("project_viewer"), subpages: true },
    );
    expect(shared.status).toBe("shared");

    const tasks = `task_id IN (${list([task.id, parent.id])})`;
    const stored = () => ({
      ...contentsOf([page.id, below.id], [file.id]),
      tasks: rows("task", `id IN (${list([task.id, parent.id])})`),
      order: rows("task_project", tasks),
      history: rows("task_history", tasks),
      comments: rows("task_comment", tasks),
      parents: rows("task_parent", tasks),
      friend: rows(
        "place_member",
        `place_id = '${project}' AND user_id = '${ids.friend}'`,
      ),
      places: `${placeOf("page", page.id)} ${placeOf("file", file.id)}`,
    });
    const before = stored();
    const paths = [
      `/tasks/${task.id}`,
      `/pages/${below.id}`,
      `/files/${file.id}`,
    ];
    for (const path of paths) {
      expect(await readersOf(path), path).toEqual(["member", "friend"]);
    }

    const choice: HandoverChoice = {
      ...to("colleague"),
      responsibleGroup: { id: group, roleId: roleId("project_viewer") },
    };
    const expected = await preview([project], choice);
    expect(expected).toMatchObject({
      projects: [
        {
          id: project,
          name: "Aus der Schublade",
          tasks: 2,
          pages: 2,
          files: 1,
          boards: 0,
        },
      ],
      losingReaders: [],
      endingShares: { total: 1, shares: [{ page: { id: page.id } }] },
      tasks: {
        newReaders: [],
        losingReaders: [],
        leaving: [],
        leavingHidden: 0,
        releasesAssignee: false,
      },
    });
    const gained: Name[] = ["colleague", "owner", "admin"];
    expect(namesOf(expected.newReaders)).toEqual(gained);
    // The lead of the group manages the project, the member is a viewer in it now.
    expect(namesOf(expected.newHistoryReaders)).toEqual(gained);

    const from = position();
    expect(await handOver([project], choice, "member")).toEqual({
      status: "handed_over",
      projects: [{ id: project, name: "Aus der Schublade", visible: true }],
    });
    expect(areaOf(project)).toBe("");
    expect(stored()).toEqual(before);
    for (const path of paths) {
      expect(await readersOf(path), path).toEqual([
        "member",
        "friend",
        ...gained,
      ]);
    }
    // The manager, the lead of the group and the owner of the workspace.
    expect(
      sql(
        `SELECT count(*) FROM app.auth_user a WHERE a.id IN (${list(Object.values(ids))}) AND app.account_has_place_permission(a.id, '${project}', 'project.manage')`,
      ),
    ).toBe("3");
    expect(await status(call("guest", "GET", `/shared-pages/${page.id}`))).toBe(
      404,
    );
    const { data } = await ok<{ data: Doc[] }>(
      call(
        "owner",
        "GET",
        `/workspaces/${ws.own}/projects?fields=id,personalAreaId,responsibleGroup&personalAreaId=none&limit=100`,
      ),
    );
    expect(data.find(({ id }) => id === project)).toMatchObject({
      personalAreaId: null,
      responsibleGroup: { id: group },
    });
    for (const n of gained) {
      expect(await told(n, from), n).toContainEqual({
        kind: "access_gained",
        type: "project",
        id: project,
        projectId: project,
      });
    }
    expectNothingLeftBehind();
    // It does not go back.
    expect(await handOver([project], choice, "member")).toMatchObject({
      status: "refused",
      projects: [{ id: project, reason: "forbidden" }],
    });
  }, 120_000);

  it("is lost to its owner who takes no part in it any more", async () => {
    const project = await newProject("Abschied");
    const task = await newTask(project, "Offen", { assignee: ids.member });
    const choice = to("colleague");
    const expected = await preview([project], choice);
    expect(namesOf(expected.losingReaders)).toEqual(["member"]);
    expect(expected.tasks.releasesAssignee).toBe(true);
    const from = position();
    expect(await handOver([project], choice, "member")).toMatchObject({
      status: "handed_over",
      projects: [{ id: project, visible: false }],
    });
    expect(await readersOf(`/tasks/${task.id}`)).toEqual([
      "colleague",
      "owner",
    ]);
    expect(
      sql(`SELECT assignee_id FROM app.task WHERE id = '${task.id}'`),
    ).toBe("");
    expect(await told("member", from)).toContainEqual({
      kind: "access_lost",
      type: "project",
      id: project,
      projectId: project,
    });
  });

  it("is handed over by the owner of the area in person alone", async () => {
    const project = await newProject("Nur meins");
    await invite(project, "friend", "project_editor", "member");
    const choice = to("colleague");
    for (const [n, reason] of [
      ["friend", "forbidden"],
      ["owner", "not_found"],
      ["colleague", "not_found"],
    ] as const) {
      const refused = {
        status: "refused",
        projects: [{ id: project, reason }],
      };
      expect(await handOver([project], choice, n), n).toEqual(refused);
      expect(
        await previewProjectHandover(actor(n), ws.own, [project], choice),
        n,
      ).toEqual(refused);
      // The database refuses on its own as well.
      expect(
        sql(`SELECT set_config('buketz.acting_account', '${ids[n]}', false);
SELECT app.may_hand_over('${project}')`),
      ).toMatch(/f$/);
    }
    expect(await handOver([project], choice, "outsider")).toEqual({
      status: "not_found",
    });
    const tokenId = sql(
      `SELECT id FROM app.api_token WHERE token_hash = '${tokens.member.hash}'`,
    );
    expect(
      await previewProjectHandover(
        { ...actor("member"), tokenId },
        ws.own,
        [project],
        choice,
      ),
    ).toEqual({ status: "forbidden" });
    expect(
      await status(
        call("member", "POST", `/workspaces/${ws.own}/project-handovers`, {
          projects: [{ id: project, version: 1 }],
          ...choice,
        }),
      ),
    ).toBe(403);
    expect(areaOf(project)).toBe(area);
  });

  it("needs a manager who may create projects when its owner may not", async () => {
    admin(
      `UPDATE app.workspace_member SET role_id = '${personalOnly}' WHERE workspace_id = '${ws.own}' AND user_id = '${ids.friend}';`,
    );
    const project = await newProject("Ohne Recht", "friend");
    for (const [choice, refusal] of [
      [to("friend"), "own_account_not_allowed"],
      [to("friend", "colleague"), "own_account_not_allowed"],
      [to("guest"), "creator_needed"],
      [to("outsider"), "unknown_manager"],
      [to(), "no_manager"],
    ] as const) {
      expect(
        await previewProjectHandover(
          actor("friend"),
          ws.own,
          [project],
          choice,
        ),
      ).toEqual({ status: refusal });
      expect(await handOver([project], choice, "friend")).toEqual({
        status: refusal,
      });
    }
    expect(areaOf(project)).not.toBe("");
    const email = (n: Name) =>
      sql(`SELECT email FROM app.auth_user WHERE id = '${ids[n]}'`);
    for (const [n, mayCreate] of [
      ["guest", false],
      ["colleague", true],
    ] as const) {
      expect(
        await findHandoverCandidate(actor("friend"), ws.own, email(n)),
      ).toMatchObject({
        status: "ok",
        candidate: { accountId: ids[n], mayCreate },
      });
    }
    expect(
      await handOver([project], to("guest", "colleague"), "friend"),
    ).toMatchObject({ status: "handed_over" });
    expect(areaOf(project)).toBe("");
    admin(
      `UPDATE app.workspace_member SET role_id = ${role("member")} WHERE workspace_id = '${ws.own}' AND user_id = '${ids.friend}';`,
    );
  });

  it("goes with others, all or none", async () => {
    const projects = [await newProject("Eins"), await newProject("Zwei")];
    const foreign = await newProject("Fremd", "colleague");
    expect(
      await handOver([...projects, foreign], to("member"), "member"),
    ).toEqual({
      status: "refused",
      projects: [{ id: foreign, reason: "not_found" }],
    });
    expect(
      await handOverProjects(
        actor("member"),
        ws.own,
        projects.map((id, i) => ({ id, version: i === 0 ? 1 : 9 })),
        to("member"),
      ),
    ).toEqual({
      status: "refused",
      projects: [
        { id: projects[1], reason: "version_conflict", currentVersion: 1 },
      ],
    });
    for (const id of projects) expect(areaOf(id)).toBe(area);
    const expected = await preview(projects, to("member"));
    expect(expected.projects.map(({ name }) => name)).toEqual(["Eins", "Zwei"]);
    expect(namesOf(expected.newReaders)).toEqual(["owner"]);
    expect(await handOver(projects, to("member"), "member")).toMatchObject({
      status: "handed_over",
      projects: [{ visible: true }, { visible: true }],
    });
    for (const id of projects) expect(areaOf(id)).toBe("");
  });
});

describe("tasks in several projects", () => {
  it("open to the members and leave where they may not be shared", async () => {
    const project = await newProject("Gemischt");
    await invite(project, "friend", "project_viewer", "member");
    const strict = randomUUID();
    const lost = randomUUID();
    admin(`INSERT INTO app.project (id, workspace_id, name) VALUES ('${strict}', '${ws.own}', 'Streng'), ('${lost}', '${ws.own}', 'Verloren');
INSERT INTO app.place_member (place_id, workspace_id, kind, user_id, role_id)
  SELECT p.id::uuid, '${ws.own}', 'project', '${ids.member}', ${role("project_editor")} FROM (VALUES ('${strict}'), ('${lost}')) p (id);`);
    const open = await newTask(team.project, "Teilbar");
    const kept = await newTask(strict, "Nicht teilbar");
    const unseen = await newTask(lost, "Nicht mehr zu sehen");
    for (const { id } of [open, kept, unseen])
      await share("member", id, project);
    admin(
      `UPDATE app.project SET sharing = 'managers' WHERE id = '${strict}';`,
    );
    expect(await removeProjectMember(actor("owner"), lost, ids.member)).toEqual(
      { status: "removed" },
    );
    // Private so far, and in the project of somebody else too, who has invited one more.
    const both = await newTask(project, "In zwei Bereichen");
    const comment = await ok(
      call("member", "POST", `/tasks/${both.id}/comments`, { body: "Hier" }),
      201,
    );
    await invite(project, "colleague", "project_editor", "member");
    const elsewhere = await newProject("Bereich des Kollegen", "colleague");
    await invite(elsewhere, "guest", "project_viewer", "colleague");
    await share("colleague", both.id, elsewhere);
    expect(await readersOf(`/tasks/${both.id}`)).toEqual([
      "member",
      "friend",
      "colleague",
      "guest",
    ]);
    expect(await readersOf(`/tasks/${open.id}`)).not.toContain("friend");

    const choice = to("member");
    const expected = await preview([project], choice);
    expect(expected.projects).toMatchObject([{ tasks: 2 }]);
    expect(expected.tasks).toMatchObject({
      leaving: [{ id: kept.id, title: "Nicht teilbar" }],
      leavingHidden: 1,
      // The member must not learn of the other area.
      losingReaders: [],
    });
    expect(namesOf(expected.tasks.newReaders)).toEqual(["friend"]);
    expect(JSON.stringify(expected)).not.toContain(elsewhere);
    expect(JSON.stringify(expected)).not.toContain(unseen.id);
    expect(JSON.stringify(expected)).not.toContain(ids.guest);

    const versions = [open, both, kept].map(({ id }) => versionOf("task", id));
    const from = position();
    expect(await handOver([project], choice, "member")).toMatchObject({
      status: "handed_over",
    });
    // The team notices that a task of its own is in a further project, and nothing of the others.
    expect([open, both, kept].map(({ id }) => versionOf("task", id))).toEqual([
      versions[0]! + 1,
      versions[1],
      versions[2],
    ]);
    const projectsOf = (task: string) =>
      sql(
        `SELECT string_agg(project_id::text, ',' ORDER BY project_id) FROM app.task_project WHERE task_id = '${task}'`,
      ).split(",");
    expect(projectsOf(open.id)).toEqual([team.project, project].sort());
    expect(projectsOf(kept.id)).toEqual([strict]);
    expect(projectsOf(unseen.id)).toEqual([lost]);
    expect(projectsOf(both.id)).toEqual([project, elsewhere].sort());

    expect(await readersOf(`/tasks/${open.id}`)).toEqual([
      "member",
      "friend",
      "colleague",
      "owner",
      "admin",
    ]);
    // Who had it in the other area alone loses it.
    expect(await readersOf(`/tasks/${both.id}`)).toEqual([
      "member",
      "friend",
      "colleague",
      "owner",
    ]);
    expect(await status(call("friend", "GET", `/tasks/${kept.id}`))).toBe(404);
    expect(await status(call("member", "GET", `/tasks/${unseen.id}`))).toBe(
      404,
    );
    expect(
      sql(
        `SELECT place_id FROM app.search_entry WHERE kind = 'comment' AND object_id = '${comment.id}'`,
      ),
    ).toBe(project);
    expect(await told("guest", from)).toContainEqual({
      kind: "delete",
      type: "task",
      id: both.id,
      projectId: elsewhere,
    });
    expect(JSON.stringify(await told("owner", from))).not.toContain(elsewhere);
    expectNothingLeftBehind();
  }, 120_000);

  it("keep what only the project knew of them", async () => {
    const field = randomUUID();
    const project = await newProject("Mit Feld");
    admin(
      `INSERT INTO app.field_definition (id, workspace_id, name, type) VALUES ('${field}', '${ws.own}', 'Notiz ${field}', 'text');`,
    );
    await ok(
      call("member", "POST", `/projects/${project}/fields`, {
        fieldId: field,
        target: "task",
      }),
      201,
    );
    const customFields = { [field]: "Merkzettel" };
    const alone = await newTask(project, "Allein", { customFields });
    const shared = await newTask(project, "Geteilt", { customFields });
    await share("member", shared.id, team.project);
    const valueOf = async (n: Name, id: string) =>
      (
        await ok<{ customFields: Record<string, unknown> }>(
          call(n, "GET", `/tasks/${id}?fields=customFields`),
        )
      ).customFields[field] ?? null;
    expect(await valueOf("member", shared.id)).toBeNull();
    expect(await handOver([project], to("member"), "member")).toMatchObject({
      status: "handed_over",
    });
    for (const id of [alone.id, shared.id]) {
      expect(await valueOf("member", id)).toBe("Merkzettel");
      expect(await valueOf("owner", id)).toBe("Merkzettel");
    }
    expectNothingLeftBehind();
  });
});
