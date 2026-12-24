import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  acting,
  call,
  enter,
  get,
  ids,
  ok,
  pathOf,
  place,
  post,
  preview,
  refusal,
  remove,
  restore,
  setUp,
  sql,
  tearDown,
  trash,
  versionOf,
  ws,
  type Name,
  type Who,
} from "./ort-loeschen-daten";
import { psql } from "./stack";

// Deleting projects in a personal area. manager is the person whose area it is, member is invited into
// the projects there. Nobody else may notice that one goes, comes back or ends.

beforeAll(setUp);
afterAll(tearDown);

type Item = Record<string, unknown> & { id: string; version: number };

const INSIDERS = ["manager", "member"] as const satisfies Name[];
const OTHERS = ["owner", "plain", "stranger", "outsider"] as const;

/** A project in the personal area of the manager, with the member invited. */
async function own(name: string): Promise<string> {
  const { id } = await post(`/workspaces/${ws.own}/projects`, {
    name,
    personal: true,
  });
  enter("project", id, "member");
  return id;
}
const team = (name: string) => place("project", name, "member", "plain");
const newTask = (project: string, title: string, more: object = {}) =>
  post<Item>(`/projects/${project}/tasks`, { title, ...more });
const versionNow = async (id: string) => (await get(`/tasks/${id}`)).version;
const share = async (task: Item, project: string) =>
  ok(
    await call("PUT", `/tasks/${task.id}/projects/${project}`, "manager", {
      version: await versionNow(task.id),
    }),
  );
const block = async (task: Item, blocker: Item) =>
  ok(await call("PUT", `/tasks/${task.id}/blocked-by/${blocker.id}`));
const below = async (task: Item, parent: Item) =>
  ok(
    await call("PUT", `/tasks/${task.id}/parent`, "manager", {
      version: await versionNow(task.id),
      parent: parent.id,
    }),
  );
const statusOf = async (path: string, who: Who) =>
  (await call("GET", path, who)).status;
const exists = (id: string) =>
  sql(`SELECT count(*) FROM app.task WHERE id = '${id}'`) === "1";
const withoutProject = () =>
  sql(
    `SELECT count(*) FROM app.task t WHERE t.workspace_id = '${ws.own}'
        AND NOT EXISTS (SELECT 1 FROM app.task_project tp WHERE tp.task_id = t.id)`,
  );

/** What the worker does once the time is over. */
function purge(project: string): void {
  sql(
    `UPDATE app.trashed_place SET deleted_at = now() - interval '31 days' WHERE place_id = '${project}'`,
  );
  while (
    psql("buketz_app", `SELECT app.purge_place('${project}', 100)`) === "t"
  );
  expect(sql(`SELECT count(*) FROM app.place WHERE id = '${project}'`)).toBe(
    "0",
  );
  expect(withoutProject()).toBe("0");
}

const changes = `/workspaces/${ws.own}/changes`;
const position = async () =>
  (await get<{ nextCursor: string }>(changes)).nextCursor;
async function told(who: Who, after: string): Promise<string[]> {
  const { data } = await get<{
    data: { kind: string; type: string; id: string; projectId: string }[];
  }>(`${changes}?limit=100&after=${after}`, who);
  return data
    .map(
      ({ kind, type, id, projectId }) => `${kind} ${type} ${id} ${projectId}`,
    )
    .sort();
}
async function nobodyElseIsTold(after: string): Promise<void> {
  for (const who of ["owner", "plain"] as const) {
    expect(await told(who, after), who).toEqual([]);
  }
}

/** All that the others can ask about these objects, as they are answered. */
async function askedByOthers(paths: string[]) {
  const answers: Record<string, unknown> = {};
  for (const who of OTHERS) {
    for (const path of paths) {
      const response = await call("GET", path, who);
      const body = await response.json();
      answers[`${who} ${path}`] = [
        response.status,
        response.ok ? body : body.error.code,
      ];
    }
    answers[`${who} search`] = acting(
      who,
      `SELECT app.search_trash('{"limit": 100}') -> 'hits';
SELECT row(l.*) FROM app.places_left_out('${ws.own}') l;
SELECT count(*) FROM app.trashed_place;
SELECT string_agg(id::text, ',' ORDER BY id) FROM app.purged;`,
    );
  }
  return answers;
}

describe("a project in a personal area", () => {
  it("is deleted and restored by the person alone, and nobody else notices", async () => {
    const shared = await team("Team");
    const project = await own("Eigenes");
    const blocked = await newTask(shared, "Wartet auf Privates");
    const child = await newTask(shared, "Unter Privatem");
    const both = await newTask(shared, "In beiden");
    const inside = await newTask(project, "Privat");
    const under = await newTask(project, "Privat darunter");
    await block(blocked, inside);
    await below(child, inside);
    await below(under, blocked);
    await share(both, project);

    const paths = [
      ...[blocked, child, both, inside, under].map(({ id }) => `/tasks/${id}`),
      `${pathOf("project", shared)}/tasks?limit=100`,
      `/workspaces/${ws.own}/tasks?limit=100&blocked=true`,
      `/workspaces/${ws.own}/tasks?limit=100&blocked=false`,
      `/workspaces/${ws.own}/projects?limit=100`,
      `/workspaces/${ws.own}/trash/places?limit=100`,
      pathOf("project", project),
      `${pathOf("project", project)}/tasks`,
      `${pathOf("project", project)}/deletion-preview`,
    ];
    const before = await askedByOthers(paths);
    expect(before[`plain /tasks/${blocked.id}`]).toMatchObject([
      200,
      {
        blocked: true,
        hiddenDependencies: { blockedBy: 1 },
        hiddenSubtasks: 0,
      },
    ]);
    const seen = async () => {
      const answers = [];
      for (const who of INSIDERS) {
        for (const { id } of [blocked, child, both, inside, under]) {
          answers.push(await get(`/tasks/${id}`, who));
        }
      }
      return answers;
    };
    const whole = await seen();

    expect(await ok(await preview("project", project))).toMatchObject({
      tasks: 3,
      tasksElsewhere: 1,
    });
    // The project of the team is not kept by one that only shows its task.
    expect(await ok(await preview("project", shared))).toMatchObject({
      tasks: 3,
      tasksElsewhere: 0,
    });
    const version = versionOf("project", project);
    await refusal(
      await remove("project", project, "member", version),
      403,
      "forbidden",
    );
    for (const who of OTHERS) {
      await refusal(
        await remove("project", project, who, version),
        404,
        "not_found",
      );
    }

    let start = await position();
    await ok(await remove("project", project));
    expect(await askedByOthers(paths)).toEqual(before);
    await nobodyElseIsTold(start);
    const touched = [blocked, child, both].map(
      ({ id }) => `upsert task ${id} ${shared}`,
    );
    for (const who of INSIDERS) {
      expect(await told(who, start), who).toEqual(
        [`access_lost project ${project} ${project}`, ...touched].sort(),
      );
      // For them it is like any deleted project: neither there nor hidden.
      expect(await get(`/tasks/${blocked.id}`, who), who).toMatchObject({
        blocked: false,
        blockedBy: [],
        hiddenDependencies: { blockedBy: 0, blocks: 0 },
        subtasks: [],
        hiddenSubtasks: 0,
        openSubtasks: 0,
      });
      expect(await get(`/tasks/${child.id}`, who), who).toMatchObject({
        parent: null,
        hiddenParent: false,
      });
      expect(await get(`/tasks/${both.id}`, who), who).toMatchObject({
        projects: [{ id: shared }],
        hiddenProjects: 0,
      });
      expect(await statusOf(`/tasks/${inside.id}`, who), who).toBe(404);
      expect(await statusOf(pathOf("project", project), who), who).toBe(404);
    }

    const inTrash = async (who: Who) =>
      (await trash(who)).data.some(({ id }) => id === project);
    expect(await inTrash("manager")).toBe(true);
    for (const who of ["member", "owner", "plain"] as const) {
      expect(await inTrash(who), who).toBe(false);
    }
    const found = (who: Who) =>
      acting(who, `SELECT app.search_trash('{"limit": 100}');`).includes(
        project,
      );
    expect(found("manager")).toBe(true);
    for (const who of ["member", "owner", "managerAgent"] as const) {
      expect(found(who), who).toBe(false);
    }
    for (const who of ["member", ...OTHERS] as const) {
      await refusal(await restore("project", project, who), 404, "not_found");
    }

    start = await position();
    await ok(await restore("project", project));
    expect(await askedByOthers(paths)).toEqual(before);
    await nobodyElseIsTold(start);
    for (const who of INSIDERS) {
      expect(await told(who, start), who).toEqual(
        [`access_gained project ${project} ${project}`, ...touched].sort(),
      );
    }
    expect(await seen()).toEqual(whole);
  });

  it("ends without a trace for the others", async () => {
    const shared = await team("Team bleibt");
    const project = await own("Endet");
    const both = await newTask(shared, "In beiden");
    await share(both, project);
    const alone = await newTask(project, "Nur privat");
    const paths = [
      `/tasks/${both.id}`,
      `/tasks/${alone.id}`,
      pathOf("project", project),
      `${pathOf("project", shared)}/tasks?limit=100`,
      `/workspaces/${ws.own}/trash/places?limit=100`,
    ];
    const before = await askedByOthers(paths);
    const start = await position();
    const loss = () =>
      sql(
        `SELECT app.unconfirmed_trash_loss('${ws.own}', 1, '365', true, NULL)`,
      );
    const counted = loss();
    await ok(await remove("project", project));
    sql(
      `UPDATE app.trashed_place SET deleted_at = now() - interval '3 days' WHERE place_id = '${project}'`,
    );
    // Whoever shortens the time of the trash is told nothing either.
    expect(loss()).toBe(counted);

    purge(project);
    expect(exists(alone.id)).toBe(false);
    expect(await askedByOthers(paths)).toEqual(before);
    await nobodyElseIsTold(start);
    for (const who of INSIDERS) {
      expect(await get(`/tasks/${both.id}`, who), who).toMatchObject({
        projects: [{ id: shared }],
        hiddenProjects: 0,
      });
    }
  });
});

describe("a task in the team and in a personal area", () => {
  async function both(assignee?: Name) {
    const shared = await team("Team");
    const project = await own("Eigenes");
    const task = await newTask(shared, "In beiden", {
      ...(assignee && { assignee: ids[assignee] }),
    });
    await share(task, project);
    const next = await newTask(project, "Wartet");
    await block(next, task);
    return { shared, project, task, next };
  }

  it("goes from both with the project of the team, and comes back to both", async () => {
    const { shared, project, task, next } = await both();
    const read = async (who: Who) => [
      await get(`/tasks/${task.id}`, who),
      await get(`/tasks/${next.id}`, who),
      await get(`${pathOf("project", project)}/tasks?limit=100`, who),
    ];
    const before = [await read("manager"), await read("member")];
    let start = await position();
    await ok(await remove("project", shared, "owner"));
    for (const who of INSIDERS) {
      expect(await statusOf(`/tasks/${task.id}`, who), who).toBe(404);
      const { data } = await get<{ data: Item[] }>(
        `${pathOf("project", project)}/tasks`,
        who,
      );
      expect(data.map(({ id }) => id)).toEqual([next.id]);
      expect(await get(`/tasks/${next.id}`, who)).toMatchObject({
        blocked: false,
        hiddenDependencies: { blockedBy: 0 },
      });
      expect(await told(who, start), who).toEqual(
        [
          `access_lost project ${shared} ${shared}`,
          `delete task ${task.id} ${project}`,
          `upsert task ${next.id} ${project}`,
        ].sort(),
      );
    }
    // Neither does the owner learn of the other project.
    expect(await told("owner", start)).toEqual([
      `access_lost project ${shared} ${shared}`,
    ]);
    start = await position();
    await ok(await restore("project", shared, "owner"));
    expect([await read("manager"), await read("member")]).toEqual(before);
    expect(await told("member", start)).toContain(
      `upsert task ${task.id} ${project}`,
    );
  });

  it("belongs to the person when they deleted the project of the team for good", async () => {
    const { shared, project, task, next } = await both("plain");
    await ok(await remove("project", shared));
    const start = await position();
    purge(shared);
    for (const who of INSIDERS) {
      expect(await get(`/tasks/${task.id}`, who), who).toMatchObject({
        projects: [{ id: project }],
        hiddenProjects: 0,
        // Whoever only edited it there does not hold it any more.
        assignee: null,
      });
      expect(await get(`/tasks/${next.id}`, who)).toMatchObject({
        blocked: true,
      });
      expect(await told(who, start), who).toEqual(
        expect.arrayContaining([
          `upsert task ${task.id} ${project}`,
          `upsert task ${next.id} ${project}`,
        ]),
      );
    }
    for (const who of ["owner", "plain"] as const) {
      expect(await statusOf(`/tasks/${task.id}`, who), who).toBe(404);
      expect(await told(who, start), who).not.toContain(
        `upsert task ${task.id} ${project}`,
      );
    }
    await ok(await remove("project", project));
    purge(project);
    expect(exists(task.id)).toBe(false);
  });

  it("ends with the project of the team when somebody else deleted that", async () => {
    const { shared, project, task, next } = await both();
    await ok(await remove("project", shared, "owner"));
    purge(shared);
    expect(exists(task.id)).toBe(false);
    for (const who of INSIDERS) {
      expect(await statusOf(`/tasks/${task.id}`, who), who).toBe(404);
      expect(await get(`/tasks/${next.id}`, who)).toMatchObject({
        blocked: false,
        projects: [{ id: project }],
      });
    }
  });

  it.each([
    ["the project of the team", true],
    ["the own one", false],
  ])("survives the end of %s in the trash", async (_, teamFirst) => {
    const { shared, project, task } = await both();
    await ok(await remove("project", teamFirst ? shared : project));
    await ok(await remove("project", teamFirst ? project : shared));
    const [first, second] = teamFirst ? [shared, project] : [project, shared];
    purge(first);
    expect(exists(task.id)).toBe(true);
    await ok(await restore("project", second));
    expect(await get(`/tasks/${task.id}`)).toMatchObject({
      projects: [{ id: second }],
      hiddenProjects: 0,
    });
    expect(await statusOf(`/tasks/${task.id}`, "plain")).toBe(
      teamFirst ? 404 : 200,
    );
    await ok(await remove("project", second));
    purge(second);
    expect(exists(task.id)).toBe(false);
  });
});
