import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  admin,
  call,
  ids,
  ok,
  setUp,
  sql,
  tearDown,
  tokens,
  ws,
  type Doc,
  type Name,
} from "./persoenlicher-bereich-daten";
import {
  assign,
  entry,
  first,
  give,
  newLists,
  newProject,
  newTask,
  share,
  usedBy,
  versionOf,
  withOwnLists,
  type Lists,
} from "./status-lists-data";
import { withoutBuiltInTemplates } from "./without-built-in-templates";
import { RULE_COLUMNS, ruleValues } from "./rule-samples";

// Statuses and types in templates of projects. The member manages the originals and saves them, the friend sees none of
// them, may create projects and nothing else, and makes a project of each template. Lists made here hold Idee, Live (of
// the checkbox), Erledigt and Verworfen, and Kampagne and Fehler. Every test gives its own another name for the first
// status, so that none finds those of another test.

beforeAll(() => {
  setUp();
  withoutBuiltInTemplates();
  admin(`DELETE FROM app.api_token WHERE user_id IN ('${ids.member}', '${ids.friend}');
INSERT INTO app.api_token (user_id, name, token_hash, prefix, can_automate) VALUES
  ('${ids.member}', 'Listen', '${tokens.member.hash}', '${tokens.member.displayPrefix}', true),
  ('${ids.friend}', 'Listen', '${tokens.friend.hash}', '${tokens.friend.displayPrefix}', true);
INSERT INTO app.auth_two_factor (secret, backup_codes, user_id, verified) VALUES ('s', 'b', '${ids.owner}', true);
UPDATE app.auth_user SET two_factor_enabled = true WHERE id = '${ids.owner}';`);
});
afterAll(tearDown);

type Omitted = { kind: string; name: string };
type Saved = Doc & { omitted: Omitted[] };
type Made = { id: string; omitted: Omitted[] };

const save = (projectId: string) =>
  ok<Saved>(
    call("member", "POST", `/workspaces/${ws.own}/templates`, {
      ...{ name: "Vorlage", projectId },
    }),
    201,
  );
const make = (template: Doc, name: string, who: Name = "friend") =>
  ok<Made>(call(who, "POST", `/templates/${template.id}/use`, { name }), 201);
const rename = ({ status }: Lists, name: string) =>
  admin(
    `UPDATE app.task_status SET name = '${name}' WHERE list_id = '${status}' AND name = 'Idee';`,
  );
const entriesOf = (kind: "status" | "type", project: string) =>
  sql(`SELECT string_agg(concat_ws(' ', e.name${kind === "status" ? ", e.category, e.color, e.is_default_done" : ""}), ', ' ORDER BY e.position)
  FROM app.project p JOIN app.task_${kind} e ON e.list_id = p.${kind}_list_id AND e.active WHERE p.id = '${project}'`);
/** The names of both lists that the project has for itself. */
const ownNames = (project: string) =>
  sql(`SELECT concat_ws(', ',
  (SELECT 'status ' || l.name FROM app.project p JOIN app.status_list l ON l.id = p.status_list_id AND l.project_id = p.id WHERE p.id = '${project}'),
  (SELECT 'type ' || l.name FROM app.project p JOIN app.type_list l ON l.id = p.type_list_id AND l.project_id = p.id WHERE p.id = '${project}'))`);
const tasksOf = (project: string) =>
  sql(`SELECT string_agg(concat_ws(' ', s.name, y.name, s.list_id = p.status_list_id, y.list_id = p.type_list_id), ', ' ORDER BY tp.position)
  FROM app.project p JOIN app.task_project tp ON tp.project_id = p.id JOIN app.task t ON t.id = tp.task_id
  JOIN app.task_status s ON s.id = t.status_id LEFT JOIN app.task_type y ON y.id = t.type_id WHERE p.id = '${project}'`);
/** What the catalogs of the workspace have, without what belongs to a project. */
const shared = () =>
  sql(`SELECT concat_ws(' ',
  (SELECT count(*) FROM app.status_list WHERE workspace_id = '${ws.own}' AND project_id IS NULL),
  (SELECT count(*) FROM app.type_list WHERE workspace_id = '${ws.own}' AND project_id IS NULL),
  (SELECT string_agg(concat(s.name, s.version), ',' ORDER BY s.id) FROM app.task_status s JOIN app.status_list l ON l.id = s.list_id
    WHERE l.workspace_id = '${ws.own}' AND l.project_id IS NULL),
  (SELECT string_agg(concat(y.name, y.version), ',' ORDER BY y.id) FROM app.task_type y JOIN app.type_list l ON l.id = y.list_id
    WHERE l.workspace_id = '${ws.own}' AND l.project_id IS NULL))`);
const addView = (project: string, name: string, filters: object) =>
  admin(`INSERT INTO app.saved_view (workspace_id, project_id, created_by, shared, name, presentation, options, position) VALUES
  ('${ws.own}', '${project}', '${ids.member}', true, '${name}', 'list', '${JSON.stringify(
    {
      ...{ group: "abschnitt", sort: "reihenfolge", descending: false },
      ...{ columns: "status", filters, fields: null },
    },
  )}', nextval('app.task_position_seq'));`);
const addRule = (project: string, from: string, to: string) =>
  admin(`INSERT INTO app.automation (workspace_id, place_id, account_id, ${RULE_COLUMNS}) VALUES
  ('${ws.own}', '${project}', '${ids.member}', ${ruleValues({ trigger: { type: "task.status_changed", value: from }, action: { type: "set_field", field: "status", value: to } })});`);
const viewsOf = (project: string) =>
  JSON.parse(
    sql(
      `SELECT COALESCE(json_object_agg(name, options -> 'filters'), '{}') FROM app.saved_view WHERE project_id = '${project}'`,
    ),
  ) as Record<string, object>;
const rulesOf = (project: string) =>
  sql(
    `SELECT string_agg(concat_ws(' ', trigger_value #>> '{}', action ->> 'value'), ', ') FROM app.automation WHERE place_id = '${project}'`,
  );
const usedLists = (project: string): Lists => {
  const [status = "", type = ""] = usedBy(project).split(" ");
  return { status, type };
};
const held = (template: Doc) =>
  sql(
    `SELECT string_agg(title || details::text || content::text, ' ') FROM app.template_part WHERE template_id = '${template.id}'`,
  );

describe("a template of a project with lists of its own", () => {
  it("makes one with the same statuses and types for whoever may only create it", async () => {
    const agency = newProject("Agentur");
    const own = withOwnLists(agency);
    rename(own, "Skizze");
    admin(`UPDATE app.status_list SET name = 'Agentur' WHERE id = '${own.status}';
UPDATE app.type_list SET name = 'Leistungen' WHERE id = '${own.type}';
UPDATE app.task_status SET color = 'pink' WHERE list_id = '${own.status}' AND name = 'Skizze';`);
    for (const type of ["Kampagne", "Fehler"]) {
      give(await newTask(agency), own, "Live", type);
    }
    const live = entry("status", own.status, "Live");
    addView(agency, "Was läuft", {
      status: [live],
      typ: [entry("type", own.type, "Kampagne")],
    });
    addRule(agency, live, entry("status", own.status, "Verworfen"));
    // The same lists, of a project that the friend does not see either.
    const neighbour = withOwnLists(newProject("Verborgener Nachbar"));
    rename(neighbour, "Skizze");

    const template = await save(agency);
    expect(template.omitted).toEqual([]);
    const before = shared();
    const { id, omitted } = await make(template, "Neue Agentur");
    expect(omitted).toEqual([]);
    expect(shared()).toBe(before);
    expect(ownNames(id)).toBe("status Agentur, type Leistungen");
    expect(entriesOf("status", id)).toBe(
      "Skizze open pink f, Live done green t, Erledigt done green f, Verworfen discarded gray f",
    );
    expect(entriesOf("status", id)).toBe(entriesOf("status", agency));
    expect(entriesOf("type", id)).toBe("Kampagne, Fehler");
    // As ever, all of them begin in the first open one.
    expect(tasksOf(id)).toBe("Skizze Kampagne t t, Skizze Fehler t t");
    const now = usedLists(id);
    const liveNow = entry("status", now.status, "Live");
    expect(viewsOf(id)).toEqual({
      "Was läuft": {
        status: [liveNow],
        typ: [entry("type", now.type, "Kampagne")],
      },
    });
    expect(rulesOf(id)).toBe(
      `${liveNow} ${entry("status", now.status, "Verworfen")}`,
    );
    const seen = await ok<Record<string, { isOwn: boolean }>>(
      call("friend", "GET", `/projects/${id}/catalogs`),
    );
    expect([seen.statuses!.isOwn, seen.taskTypes!.isOwn]).toEqual([true, true]);
    // Who follows the changes hears of both lists.
    expect(
      sql(`SELECT count(DISTINCT object_id) FROM app.change WHERE project_id = '${id}'
        AND object_id IN ('${now.status}', '${now.type}')`),
    ).toBe("2");
  });

  it("uses lists of the workspace that are the same", async () => {
    const project = newProject("Werbung");
    rename(withOwnLists(project), "Einfall");
    give(await newTask(project), usedLists(project), "Live", "Kampagne");
    const template = await save(project);
    const [lists, later] = [newLists(), newLists()];
    rename(lists, "einfall");
    rename(later, "Einfall");
    const { id } = await make(template, "Neue Werbung");
    expect(usedLists(id).status).toBe(lists.status);
    expect(ownNames(id)).toBe("");
    expect(tasksOf(id)).toBe("einfall Kampagne t t");

    // One more at the end and it is another list.
    admin(`INSERT INTO app.task_status (workspace_id, list_id, name, position, category) VALUES
  ('${ws.own}', '${lists.status}', 'Mehr', 200, 'open'), ('${ws.own}', '${later.status}', 'Mehr', 200, 'open');`);
    const { id: other } = await make(template, "Noch eine");
    expect(ownNames(other)).toBe("status Liste");
  });
});

describe("a template of a project with lists of the workspace", () => {
  it("keeps to them as long as they have what it needs", async () => {
    const project = newProject("Vertrieb");
    const lists = newLists();
    rename(lists, "Anfrage");
    assign(project, lists);
    const live = entry("status", lists.status, "Live");
    addView(project, "Gewonnen", { status: [live] });
    const template = await save(project);
    admin(`UPDATE app.task_status SET name = 'Kontakt' WHERE list_id = '${lists.status}' AND name = 'Anfrage';
UPDATE app.task_status SET active = false WHERE list_id = '${lists.status}' AND name = 'Verworfen';`);
    const { id } = await make(template, "Vertrieb Süd");
    expect(usedLists(id).status).toBe(lists.status);
    expect(viewsOf(id)).toEqual({ Gewonnen: { status: [live] } });

    admin(`UPDATE app.task_status SET is_default_done = false WHERE list_id = '${lists.status}' AND name = 'Live';
UPDATE app.task_status SET active = false WHERE id = '${live}';
UPDATE app.task_status SET is_default_done = true WHERE list_id = '${lists.status}' AND name = 'Erledigt';`);
    const { id: other, omitted } = await make(template, "Vertrieb Nord");
    expect(omitted).toEqual([]);
    expect(ownNames(other)).toBe("status Liste");
    expect(entriesOf("status", other)).toMatch(/^Anfrage .*Live .*Verworfen/);
    expect(viewsOf(other)).toEqual({
      Gewonnen: {
        status: [entry("status", usedLists(other).status, "Live")],
      },
    });
  });

  it("makes a whole project while somebody deletes one", async () => {
    const project = newProject("Gleichzeitig");
    const lists = newLists();
    rename(lists, "Eben noch");
    assign(project, lists);
    const entries = entriesOf("status", project);
    const template = await save(project);
    const [{ id }] = await Promise.all([
      make(template, "Gerade so"),
      ok(
        call(
          "owner",
          "DELETE",
          `/workspaces/${ws.own}/catalogs/statuses/lists/${lists.status}`,
          undefined,
          { "If-Match": versionOf("status_list", lists.status) },
        ),
        204,
      ),
    ]);
    expect(ownNames(id)).toMatch(/^status Liste/);
    expect(entriesOf("status", id)).toBe(entries);
    expect(entriesOf("status", project)).toBe(entries);
  });
});

describe("a template of a project with statuses and types of other lists", () => {
  it("names those of its own list alone", async () => {
    const open = newProject("Offenes Projekt");
    const secret = newProject("Tresor", { member: "project_manager" });
    const hidden = withOwnLists(secret);
    rename(hidden, "Quitte");
    admin(
      `UPDATE app.task_type SET name = 'Birne' WHERE list_id = '${hidden.type}' AND name = 'Kampagne';`,
    );
    for (const type of ["Birne", "Fehler"]) {
      const task = await newTask(secret);
      await share(task, open);
      give(task, hidden, "Quitte", type);
    }
    // One that the member sees nothing of.
    const unknown = withOwnLists(newProject("Fremd", {}));
    const of = (name: string, { status } = hidden) =>
      entry("status", status, name);
    addView(open, "Neues", { status: [of("Quitte"), of("Live")] });
    addView(open, "Unbekanntes", { status: [of("Idee", unknown)] });
    addView(open, "Birnen", { typ: [entry("type", hidden.type, "Birne")] });
    addRule(open, of("Quitte"), of("Erledigt"));

    const template = await save(open);
    expect(template.omitted).toEqual([
      { kind: "task_type", name: "Birne" },
      { kind: "view", name: "Unbekanntes" },
      { kind: "view", name: "Birnen" },
    ]);
    const text = held(template);
    for (const gone of [
      ...["Quitte", "Birne", "Tresor", secret, hidden.status, hidden.type],
      ...[of("Quitte"), of("Live"), of("Erledigt"), of("Idee", unknown)],
      entry("type", hidden.type, "Fehler"),
    ]) {
      expect(text, gone).not.toContain(gone);
    }
    const { id, omitted } = await make(template, "Daraus");
    expect(omitted).toEqual([]);
    expect(usedBy(id)).toBe(usedBy(open));
    expect(tasksOf(id)).toBe("Offen t, Offen Fehler t t");
    const [begun, done] = ["Offen", "Erledigt"].map((name) =>
      entry("status", first().status, name),
    );
    expect(viewsOf(id)).toEqual({ Neues: { status: [begun, done] } });
    expect(rulesOf(id)).toBe(`${begun} ${done}`);
  });
});

describe("a template from before there were lists", () => {
  /** As it was then: only what something in it names, and rules in the place of workflows. */
  const makeOld = (
    template: Doc,
    types: string[],
    statuses: string[],
    rules: object[] = [],
  ) => {
    const some = (key: string, names: string[]) =>
      `(SELECT COALESCE(json_agg(e), '[]') FROM json_array_elements(content #> '{catalogs,${key}}') e
         WHERE e ->> 'name' = ANY ('{${names.join(",")}}'))`;
    admin(`UPDATE app.template SET format = 1 WHERE id = '${template.id}';
UPDATE app.template_part SET format = 1 WHERE template_id = '${template.id}';
UPDATE app.template_part SET content = (content::jsonb || jsonb_build_object('catalogs', json_build_object(
    'statuses', ${some("statuses", statuses)}, 'taskTypes', ${some("taskTypes", types)}, 'labels', '[]'::json, 'fields', '[]'::json),
    'project', (content::jsonb -> 'project') - 'workflows' || '${JSON.stringify({ rules })}'))::json
  WHERE template_id = '${template.id}' AND kind = 'project';`);
  };
  const project = async (name: string) => {
    const id = newProject(name);
    const own = withOwnLists(id);
    admin(
      `UPDATE app.task_status SET name = '${name}' WHERE list_id = '${own.status}' AND name = 'Live';`,
    );
    give(await newTask(id), own, "Erledigt", "Fehler");
    return { id, own };
  };

  it("uses the first list as long as that has what it names", async () => {
    const { id: origin, own } = await project("Alt");
    addView(origin, "Fertig", {
      status: [entry("status", own.status, "Erledigt")],
    });
    const template = await save(origin);
    const finished = entry("status", own.status, "Erledigt");
    makeOld(
      template,
      ["Fehler"],
      ["Erledigt"],
      [
        {
          trigger: { type: "task.status_changed", value: finished },
          action: { type: "set_field", field: "status", value: finished },
        },
      ],
    );
    const { id, omitted } = await make(template, "Wie früher");
    expect(omitted).toEqual([]);
    expect(usedLists(id)).toEqual(first());
    expect(tasksOf(id)).toBe("Offen Fehler t t");
    expect(viewsOf(id)).toEqual({
      Fertig: { status: [entry("status", first().status, "Erledigt")] },
    });
    const now = entry("status", first().status, "Erledigt");
    expect(rulesOf(id)).toBe(`${now} ${now}`);
  });

  it("uses another one that has it, or else the first with what it lacks", async () => {
    const { id: origin, own } = await project("Veröffentlicht");
    addView(origin, "Draußen", {
      status: [entry("status", own.status, "Veröffentlicht")],
    });
    const template = await save(origin);
    makeOld(template, ["Fehler"], ["Veröffentlicht"]);
    const before = shared();
    // Not even for who administers the catalogs it adds anything to them.
    for (const who of ["friend", "owner"] as const) {
      const { id, omitted } = await make(template, `Von ${who}`, who);
      expect(omitted).toEqual([]);
      expect(ownNames(id)).toBe("status Standard");
      expect(entriesOf("status", id)).toMatch(
        /^Offen open .*, Erledigt done green t, Verworfen discarded gray f, Veröffentlicht done green f$/,
      );
      const { status } = usedLists(id);
      expect(viewsOf(id)).toEqual({
        Draußen: { status: [entry("status", status, "Veröffentlicht")] },
      });
      expect(tasksOf(id)).toBe("Offen Fehler t t");
    }
    expect(shared()).toBe(before);

    const fitting = newLists();
    admin(
      `UPDATE app.task_status SET name = 'Veröffentlicht' WHERE list_id = '${fitting.status}' AND name = 'Live';`,
    );
    const { id } = await make(template, "Mit passender Liste");
    expect(usedLists(id)).toEqual({
      ...{ status: fitting.status, type: first().type },
    });
  });

  it("has its lists once it is saved anew", async () => {
    const { id: origin } = await project("Ersetzt");
    const template = await save(origin);
    makeOld(template, ["Fehler"], []);
    await ok(
      call("member", "POST", `/templates/${template.id}/replace`, {
        version: template.version,
      }),
    );
    const { id } = await make(template, "Wieder vollständig");
    expect(ownNames(id)).toMatch(/^status Liste/);
    expect(entriesOf("status", id)).toBe(entriesOf("status", origin));
  });
});
