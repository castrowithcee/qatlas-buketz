import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  changeAutomation,
  createAutomation,
  listAutomations,
  removeAutomation,
} from "@/lib/automations";
import { workflowOfRule } from "@/lib/automations/as-workflow";
import type { Actor } from "@/lib/auth/actor";
import { openPersonal } from "@/lib/personal";
import {
  changeWorkflow,
  createWorkflow,
  deleteWorkflow,
  getWorkflow,
  getWorkflowVersion,
  publishWorkflow,
  restoreWorkflow,
  switchWorkflow,
  type WorkflowPlace,
  type WorkflowState,
} from "@/lib/workflows/operations";
import { readWorkflow, type Workflow } from "@/lib/workflows/schema";
import {
  acting,
  actor,
  admin,
  ids,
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

// Workflows as they are stored: drafts, versions, whom they act for, their trash and who reaches them where. The
// member and the colleague manage the project, the base and the teamspace.
vi.mock("@/lib/db", async () => import("./psql-db"));

const hidden = randomUUID();
const field = randomUUID();
const table = randomUUID();
const button = randomUUID();
const token = randomUUID();
let area = "";
const project: WorkflowPlace = { kind: "project", id: team.project };
const base: WorkflowPlace = { kind: "base", id: team.base };
const member = actor("member");
const colleague = actor("colleague");
const agent: Actor = { ...member, tokenId: token };

/** A rule as a workflow. */
const simple = (title: string, projectId: string = team.project) =>
  workflowOfRule({
    trigger: { type: "task.created" },
    action: { type: "create_task", projectId, title },
  });
const pressed = workflowOfRule({
  trigger: { type: "entry.button_pressed", tableId: table, fieldId: button },
  action: { type: "create_task", projectId: team.project, title: "{Name}" },
});
function several(): Workflow {
  const read = readWorkflow({
    version: 1,
    steps: [
      { id: "start", type: "task.created" },
      {
        id: "high",
        type: "flow.if",
        settings: {
          match: "all",
          conditions: [
            {
              data: "start.task.priority",
              ...{ comparison: "eq", values: ["high"] },
            },
          ],
        },
      },
      {
        id: "follow",
        type: "task.create",
        settings: {
          projectId: team.project,
          title: "{{start.task.title}} prüfen",
        },
      },
      {
        id: "tell",
        type: "notification.send",
        settings: {
          ...{ to: { data: "start.task.assignee" }, about: "follow.task" },
        },
      },
    ],
    connections: [
      { from: "start", to: "high" },
      { from: "high", outlet: "met", to: "follow" },
      { from: "follow", to: "tell" },
    ],
  });
  if (!read.ok) throw new Error(JSON.stringify(read.issues));
  return read.workflow;
}

/** The answer when it has this status. */
async function got<R extends { status: string }, S extends R["status"]>(
  result: Promise<R>,
  status: S,
) {
  const answer = await result;
  expect(answer.status, JSON.stringify(answer)).toBe(status);
  return answer as Extract<R, { status: S }>;
}
const draft = async (
  document: Workflow,
  place = project,
  who = member,
): Promise<WorkflowState> =>
  (await got(createWorkflow(who, place, { document }), "created")).workflow;
const publish = async (
  { id, version }: WorkflowState,
  place = project,
  who = member,
) =>
  (await got(publishWorkflow(who, place, id, version), "published")).workflow;
const edit = async (
  { id, version }: WorkflowState,
  document: Workflow,
  who = colleague,
) =>
  (
    await got(
      changeWorkflow(who, project, id, { document, version }),
      "changed",
    )
  ).workflow;
const remove = (
  { id, version }: WorkflowState,
  place = project,
  who = member,
) => got(deleteWorkflow(who, place, id, version), "deleted");
const waiting = (id: string) =>
  sql(
    `SELECT string_agg(concat_ws(' ', status, reason), ', ' ORDER BY seq) FROM app.automation_run WHERE automation_id = '${id}'`,
  );
/** One that waits, as the trigger of a task would leave it. */
const queue = (id: string) =>
  admin(`INSERT INTO app.automation_run (automation_id, workspace_id, object_type, object_id, occasion, happened_at, next_attempt_at)
  VALUES ('${id}', '${ws.own}', 'task', '${team.task}', 'event:${randomUUID()}', now(), now() + interval '1 day');`);
const seenBy = (who: Name) =>
  acting(
    who,
    `SELECT (SELECT count(*) FROM app.automation WHERE workspace_id = '${ws.own}') || ' ' ||
            (SELECT count(*) FROM app.automation_version WHERE workspace_id = '${ws.own}');`,
  );
const clear = () =>
  admin(`DELETE FROM app.automation WHERE workspace_id = '${ws.own}';`);

beforeAll(async () => {
  setUp();
  for (const place of [team.project, team.base, team.teamspace]) {
    setRole("member", "project_manager", place);
    setRole("colleague", "project_manager", place);
  }
  admin(`INSERT INTO app.project (id, workspace_id, name) VALUES ('${hidden}', '${ws.own}', 'Verborgen');
INSERT INTO app.place_member (place_id, workspace_id, kind, user_id, role_id)
  VALUES ('${hidden}', '${ws.own}', 'project', '${ids.member}', ${role("project_manager")});
INSERT INTO app.field_definition (id, workspace_id, name, type) VALUES ('${field}', '${ws.own}', 'Kunde', 'text');
INSERT INTO app.project_field (project_id, definition_id, workspace_id, target, position) VALUES ('${team.project}', '${field}', '${ws.own}', 'task', 1);
INSERT INTO app.base_table (id, workspace_id, base_id, name, position) VALUES ('${table}', '${ws.own}', '${team.base}', 'Weine', 1);
INSERT INTO app.base_field (id, workspace_id, base_id, table_id, name, type, position) VALUES ('${button}', '${ws.own}', '${team.base}', '${table}', 'Bestellen', 'button', 1);
INSERT INTO app.base_button (field_id, workspace_id, base_id, table_id, label) VALUES ('${button}', '${ws.own}', '${team.base}', '${table}', 'Bestellen');
INSERT INTO app.api_token (id, user_id, name, token_hash, prefix, can_automate) VALUES ('${token}', '${ids.member}', 'Automat', '${token}', 'x', true);`);
  const opened = await got(openPersonal(member, ws.own), "open");
  area = opened.personal.id;
  admin(`INSERT INTO app.place_member (place_id, workspace_id, kind, user_id, role_id)
  VALUES ('${area}', '${ws.own}', 'personal', '${ids.friend}', ${role("project_editor")});`);
});
afterAll(() => {
  clear();
  tearDown();
});

describe("a draft", () => {
  it("is kept in any place, whatever it lacks, and does nothing", async () => {
    for (const place of [
      project,
      base,
      { kind: "teamspace", id: team.teamspace },
      { kind: "personal", id: area },
    ] satisfies WorkflowPlace[]) {
      const made = await draft(several(), place);
      expect(made).toMatchObject({
        ...{ active: false, pauseReason: "manual", published: null },
        ...{ hasDraft: true, name: "", placeId: place.id, version: 1 },
      });
      const read = await got(getWorkflow(member, place, made.id), "ok");
      expect(read.document).toEqual(several());
      const refused = await got(
        publishWorkflow(member, place, made.id, 1),
        "incomplete",
      );
      expect(refused.findings.map(({ code }) => code)).toContain(
        place.kind === "project" ? "not_runnable" : "wrong_place",
      );
      await got(switchWorkflow(member, place, made.id, true, 1), "unpublished");
    }
    expect(
      sql(
        `SELECT bool_or(num_nonnulls(trigger_type, watches, action, token_id) > 0) FROM app.automation WHERE workspace_id = '${ws.own}'`,
      ),
    ).toBe("f");
    clear();
  });

  it("changes neither what runs nor for whom, until somebody publishes it", async () => {
    const first = await publish(await draft(simple("Eins")));
    expect(first).toMatchObject({
      ...{ active: true, hasDraft: false, account: { id: ids.member } },
      published: { number: 1, publishedBy: { id: ids.member } },
    });
    queue(first.id);
    const named = await got(
      changeWorkflow(colleague, project, first.id, {
        ...{ name: "Nachfassen", version: first.version },
      }),
      "changed",
    );
    const edited = await edit(named.workflow, simple("Zwei"));
    expect(edited).toMatchObject({
      ...{ active: true, hasDraft: true, name: "Nachfassen" },
      ...{ account: { id: ids.member }, published: first.published },
    });
    expect(waiting(first.id)).toBe("waiting");
    expect(
      sql(
        `SELECT action ->> 'title' FROM app.automation WHERE id = '${first.id}'`,
      ),
    ).toBe("Eins");
    await got(
      changeWorkflow(member, project, first.id, {
        ...{ document: simple("Drei"), version: named.workflow.version },
      }),
      "version_conflict",
    );

    const second = await publish(edited, project, colleague);
    expect(second).toMatchObject({
      ...{ active: true, hasDraft: false, account: { id: ids.colleague } },
      published: { number: 2, publishedBy: { id: ids.colleague } },
    });
    expect(waiting(first.id)).toBe("canceled changed");
    const version = (number: number) =>
      getWorkflowVersion(member, project, first.id, number);
    expect(await got(version(1), "ok")).toMatchObject({
      ...{ document: simple("Eins"), publishedBy: { id: ids.member } },
    });
    expect(await got(version(2), "ok")).toMatchObject({
      ...{ document: simple("Zwei"), publishedBy: { id: ids.colleague } },
    });
    await got(version(3), "not_found");
    await got(
      publishWorkflow(member, project, first.id, second.version),
      "no_draft",
    );
    // The same as what runs is no change.
    expect((await edit(second, simple("Zwei"))).hasDraft).toBe(false);
    clear();
  });

  it("is published by nobody who could not do what it says", async () => {
    const made = await draft(simple("Dort", hidden));
    const refused = await got(
      publishWorkflow(colleague, project, made.id, made.version),
      "unusable",
    );
    expect(refused.stepId).toBe("action");
    const read = await got(getWorkflow(colleague, project, made.id), "ok");
    expect(read.document.steps[1]!.settings.projectId).toBeNull();
    // What is hidden from whoever saves it stays.
    const renamed = structuredClone(read.document);
    renamed.steps[1]!.settings.title = "Da";
    const edited = await edit(made, renamed);
    const { document } = await got(getWorkflow(member, project, made.id), "ok");
    expect(document).toEqual(simple("Da", hidden));
    await publish(edited);
    clear();
  });
});

describe("the former endpoints", () => {
  it("only show, switch and delete what is no rule", async () => {
    const plain = await draft(several());
    const made = await publish(await draft(simple("Regel")));
    const changed = await edit(made, several());
    const { items } = await got(listAutomations(member, team.project), "ok");
    expect(items).toMatchObject([
      { id: plain.id, readOnly: true, trigger: null, action: null },
      {
        ...{ id: made.id, readOnly: true, active: true },
        trigger: { type: "task.created" },
        action: { type: "create_task", title: "Regel" },
      },
    ]);
    const change = (
      { id, version }: WorkflowState,
      what: object,
    ): ReturnType<typeof changeAutomation> =>
      changeAutomation(member, team.project, id, { version, ...what });
    const trigger = { type: "task.created" };
    await got(change(changed, { trigger }), "read_only");
    await got(change(plain, { trigger }), "read_only");
    await got(change(plain, { active: true }), "unpublished");
    const off = await got(change(changed, { active: false }), "changed");
    expect(off.automation).toMatchObject({ active: false, readOnly: true });
    const read = await got(getWorkflow(member, project, made.id), "ok");
    expect(read.document).toEqual(several());
    await got(
      removeAutomation(member, team.project, made.id, off.automation.version),
      "removed",
    );
    clear();
  });

  it("keep what a rule was before they change it", async () => {
    const { automation } = await got(
      createAutomation(member, team.project, {
        trigger: { type: "task.created" },
        action: { type: "notify", accountId: null },
      }),
      "created",
    );
    expect(automation).toMatchObject({ name: "", readOnly: false });
    const { id, version } = automation;
    await got(
      changeAutomation(colleague, team.project, id, {
        ...{ trigger: { type: "task.deadline_reached" }, version },
      }),
      "changed",
    );
    const before = await got(getWorkflowVersion(member, project, id, 1), "ok");
    expect(before.document.steps[0]!.type).toBe("task.created");
    const now = await got(getWorkflow(member, project, id), "ok");
    expect(now.workflow).toMatchObject({
      ...{ account: { id: ids.colleague }, published: { number: 2 } },
    });
    clear();
  });
});

describe("the trash", () => {
  it("takes a workflow with its log and frees its button", async () => {
    const made = await publish(await draft(pressed, base), base);
    queue(made.id);
    const other = await draft(pressed, base);
    const taken = await got(
      publishWorkflow(member, base, other.id, other.version),
      "unusable",
    );
    expect(taken.stepId).toBe("trigger");
    await remove(made, base);
    expect(waiting(made.id)).toBe("canceled paused");
    await got(getWorkflow(member, base, made.id), "not_found");
    await publish(other, base);

    await got(restoreWorkflow(member, base, made.id), "button_taken");
    await got(restoreWorkflow(actor("owner"), project, made.id), "not_found");
    await got(restoreWorkflow(actor("admin"), base, made.id), "forbidden");
    const { workflow } = await got(getWorkflow(member, base, other.id), "ok");
    await remove(workflow, base);
    const back = await got(
      restoreWorkflow(colleague, base, made.id),
      "restored",
    );
    // Off, as it would act for somebody who did not ask for it.
    expect(back.workflow).toMatchObject({
      ...{ active: false, pauseReason: "manual", account: { id: ids.member } },
      published: made.published,
    });
    expect(
      sql(
        `SELECT concat_ws(' ', deleted_by, deleted_token_name, trigger_type) FROM app.automation WHERE id = '${made.id}'`,
      ),
    ).toBe("entry.button_pressed");
    const on = await got(
      switchWorkflow(colleague, base, made.id, true, back.workflow.version),
      "changed",
    );
    expect(on.workflow).toMatchObject({
      ...{ active: true, account: { id: ids.colleague } },
    });
    clear();
  });

  it("is emptied by the worker alone, and after its time", async () => {
    const made = await publish(await draft(simple("Weg")));
    const kept = await publish(await draft(simple("Noch da")));
    await remove(made);
    await remove(kept);
    admin(
      `UPDATE app.automation SET deleted_at = now() - interval '400 days' WHERE id = '${made.id}';`,
    );
    await got(restoreWorkflow(member, project, made.id), "not_found");
    expect(acting("member", "SELECT app.purge_automations(10);")).toMatch(
      /only the worker/,
    );
    sql("SELECT app.purge_automations(1000)");
    expect(
      sql(`SELECT id FROM app.automation WHERE workspace_id = '${ws.own}'`),
    ).toBe(kept.id);
    clear();
  });
});

describe("nobody else", () => {
  it("learns of workflows", async () => {
    const made = await publish(await draft(simple("Eins")));
    await publish(await edit(made, simple("Zwei"), member));
    await draft(several(), { kind: "personal", id: area });
    await remove(await draft(several()));
    // With the one in the personal area, which not even an owner sees.
    expect(seenBy("member")).toBe("2 1");
    expect(seenBy("colleague")).toBe("1 1");
    expect(seenBy("owner")).toBe("1 1");
    for (const who of ["friend", "admin", "guest", "outsider"] as const) {
      expect(seenBy(who), who).toBe("0 0");
    }
    for (const who of ["owner", "friend", "outsider"] as const) {
      await got(
        createWorkflow(
          actor(who),
          { kind: "personal", id: area },
          { document: several() },
        ),
        // Who is invited there knows of the area.
        who === "friend" ? "forbidden" : "not_found",
      );
    }
    await got(getWorkflow(actor("admin"), project, made.id), "forbidden");
    await got(getWorkflow(actor("outsider"), project, made.id), "not_found");
    clear();
  });

  it("gets past the operations in the database", async () => {
    const made = await publish(await draft(simple("Eins")));
    const tried = (statement: string, who: Name = "colleague") =>
      acting(who, statement);
    const where = `WHERE id = '${made.id}'`;
    for (const statement of [
      `UPDATE app.automation SET published_by = '${ids.owner}' ${where};`,
      `UPDATE app.automation SET published_number = 7 ${where};`,
      `UPDATE app.automation SET token_id = NULL ${where};`,
      `DELETE FROM app.automation ${where};`,
      `INSERT INTO app.automation_version (automation_id, workspace_id, number, document) VALUES ('${made.id}', '${ws.own}', 9, '{}');`,
    ]) {
      expect(tried(statement), statement).toMatch(/permission denied/);
    }
    const acts = /acts for whoever publishes it or switches it on/;
    for (const change of [
      `published = jsonb_set(published, '{steps,1,settings,title}', '"x"')`,
      `account_id = '${ids.owner}'`,
    ]) {
      expect(
        tried(`UPDATE app.automation SET ${change} ${where};`),
        change,
      ).toMatch(acts);
    }
    expect(
      tried(
        `UPDATE app.automation SET paused_at = now(), pause_reason = 'manual' ${where};
UPDATE app.automation SET paused_at = NULL, pause_reason = NULL ${where};`,
      ),
    ).toMatch(acts);
    expect(
      tried(
        `UPDATE app.automation SET published = NULL, account_id = '${ids.colleague}', draft = published ${where};`,
      ),
    ).toMatch(/stays published/);
    expect(
      tried(
        `UPDATE app.automation SET draft = published ${where} RETURNING 1;`,
        "outsider",
      ),
    ).toBe("");
    clear();
  });
});

describe("a token", () => {
  it("is named by what it publishes, and by no draft or deletion", async () => {
    const tokenOf = (id: string) =>
      sql(
        `SELECT concat_ws(' ', token_name, published_token_name, deleted_token_name) FROM app.automation WHERE id = '${id}'`,
      );
    const made = await draft(simple("Eins"), project, agent);
    expect(tokenOf(made.id)).toBe("");
    const first = await publish(made, project, agent);
    expect(tokenOf(made.id)).toBe("Automat Automat");
    const second = await publish(await edit(first, simple("Zwei")));
    expect(tokenOf(made.id)).toBe("");
    expect(
      await got(getWorkflowVersion(member, project, made.id, 1), "ok"),
    ).toMatchObject({ tokenName: "Automat" });
    const third = await edit(second, simple("Drei"), agent);
    await remove(third, project, agent);
    expect(tokenOf(made.id)).toBe("Automat");
    // It goes, and what it deleted stays.
    admin(`DELETE FROM app.api_token WHERE id = '${token}';`);
    expect(
      sql(`SELECT count(*) FROM app.automation WHERE id = '${made.id}'`),
    ).toBe("1");
    clear();
  });
});

describe("what workflows name", () => {
  it("follows a field and a list that give way to copies, in every version", async () => {
    const named = `customFields.${field}`;
    const [former, latter] = [randomUUID(), randomUUID()];
    const document = (type: string) =>
      workflowOfRule({
        trigger: { type: "task.field_changed", field: named },
        action: { type: "set_field", field: "type", value: type },
      });
    const made = await draft(document(former));
    // Neither type is one that could be chosen.
    admin(`BEGIN;
ALTER TABLE app.automation DISABLE TRIGGER automation_publication;
UPDATE app.automation SET published = draft, published_number = 2 WHERE id = '${made.id}';
INSERT INTO app.automation_version (automation_id, workspace_id, number, document)
  SELECT id, workspace_id, 1, draft FROM app.automation WHERE id = '${made.id}';
ALTER TABLE app.automation ENABLE TRIGGER automation_publication;
COMMIT;`);
    const everywhere = () =>
      sql(`SELECT concat_ws(' ', a.published, a.draft, v.document, a.trigger_field, a.action)
  FROM app.automation a JOIN app.automation_version v ON v.automation_id = a.id WHERE a.id = '${made.id}'`);
    const count = (id: string) => everywhere().split(id).length - 1;
    expect([count(former), count(field)]).toEqual([4, 4]);

    admin(
      `SELECT app.follow_copied_list('type', '${team.project}', (SELECT type_list_id FROM app.project WHERE id = '${team.project}'), '{"${former}": "${latter}"}');`,
    );
    expect([count(former), count(latter)]).toEqual([0, 4]);

    const version = sql(
      `SELECT version FROM app.field_definition WHERE id = '${field}'`,
    );
    const detached = JSON.parse(
      psqlSession(
        "buketz_app",
        `BEGIN;
SELECT set_config('buketz.acting_account', '${ids.member}', true) \\g /dev/null
SELECT app.detach_field('${field}', '${team.project}', ${version});
COMMIT;`,
      ),
    );
    expect(detached.status).toBe("detached");
    expect([count(field), count(detached.fieldId)]).toEqual([0, 4]);
    clear();
  });
});
