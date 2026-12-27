import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  readContents,
  readLines,
  LINES_PER_PAGE,
} from "@/app/(app)/workspaces/[id]/protokoll/data";
import { EMPTY_STATE } from "@/app/_ui/log/address";
import { workspaceLogPath } from "@/lib/auth/routes";
import { restoreTask } from "@/lib/tasks";
import {
  acting,
  admin,
  cookies,
  enter,
  ids,
  newPlace,
  secure,
  setUp,
  sql,
  tearDown,
  ws,
  type Name,
  type Who,
} from "./ort-loeschen-daten";
import { baseUrl } from "./stack";

// The page of the audit log of a workspace, as the server sends it. Reading further pages runs against
// the runtime role through psql-db.ts.
vi.mock("@/lib/db", async () => import("./psql-db"));

const path = workspaceLogPath(ws.own);
const place = { hidden: "", open: "" };
const HIDDEN = "Geheimes Projekt";
const task = {
  hidden: "Verborgene Kuendigung",
  agent: "Offene Rechnung",
  old: "Altes Angebot",
  restored: "Zurueckgeholter Vertrag",
};
const line = {} as Record<keyof typeof task, string>;
const DAY = 86_400_000;
const daysAgo = (days: number) =>
  new Date(Date.now() - days * DAY).toISOString().slice(0, 10);

const get = (query: string, who: Name) =>
  fetch(new URL(path + query, baseUrl), {
    headers: { Cookie: cookies[who] },
    redirect: "manual",
  });
async function html(query = "", who: Name = "owner"): Promise<string> {
  const response = await get(query, who);
  expect(response.status, `${who} ${query}`).toBe(200);
  return response.text();
}
/** Which of the four the page shows. */
async function shown(query: string, who: Name = "owner") {
  const text = await html(query, who);
  return Object.entries(task)
    .filter(([, title]) => text.includes(`„${title}“`))
    .map(([key]) => key)
    .sort();
}

function discarded(who: Who, title: string, project: string): string {
  const id = randomUUID();
  admin(`BEGIN;
INSERT INTO app.task (id, workspace_id, title, status_id)
  SELECT '${id}', '${ws.own}', '${title}', (SELECT id FROM app.task_status WHERE workspace_id = '${ws.own}' LIMIT 1);
INSERT INTO app.task_project (task_id, project_id, workspace_id) VALUES ('${id}', '${project}', '${ws.own}');
COMMIT;`);
  expect(
    acting(
      who,
      `UPDATE app.task SET deleted_at = clock_timestamp() WHERE id = '${id}';`,
    ),
  ).not.toContain("ERROR");
  return id;
}
const lineOf = (id: string, action = "deleted") =>
  sql(
    `SELECT e.line_id FROM app.audit_entry e JOIN app.audit_item i ON i.entry_id = e.id
      WHERE i.object_id = '${id}' AND e.action = '${action}' LIMIT 1`,
  );

beforeAll(async () => {
  await setUp();
  place.hidden = (await newPlace("project", HIDDEN)).id;
  place.open = (await newPlace("project", "Offenes Projekt")).id;
  enter("project", place.open, "admin", "viewer");
  enter("project", place.open, "member");
  secure("owner", "admin", "member", "plain", "stranger", "outsider");

  line.hidden = lineOf(discarded("manager", task.hidden, place.hidden));
  line.agent = lineOf(discarded("managerAgent", task.agent, place.open));
  const old = discarded("owner", task.old, place.open);
  line.old = lineOf(old);
  admin(
    `UPDATE app.audit_entry SET at = now() - interval '60 days' WHERE line_id = '${line.old}';`,
  );
  const back = discarded("member", task.restored, place.open);
  const version = Number(
    sql(`SELECT version FROM app.task WHERE id = '${back}'`),
  );
  expect(
    await restoreTask({ accountId: ids.member }, back, version),
  ).toMatchObject({ status: "restored" });
  line.restored = lineOf(back, "restored");
  // Its deletion would name it as well.
  admin(
    `DELETE FROM app.audit_entry WHERE line_id = '${lineOf(back)}' AND action = 'deleted';`,
  );
});
afterAll(tearDown);

describe("the page of the audit log", () => {
  it("has its place in the administration", async () => {
    const text = await html();
    expect(text).toContain(`href="${path}"`);
    expect(text).toContain("Ältere Einträge werden nach 24 Monaten gelöscht.");
  });

  it("searches and filters, each alone and together", async () => {
    const all = ["agent", "hidden", "old", "restored"];
    expect(await shown("")).toEqual(all);
    const agent = sql(
      `SELECT id FROM app.api_token WHERE user_id = '${ids.manager}'`,
    );
    for (const [query, expected] of [
      ["?suche=rechnung", ["agent"]],
      [`?person=${ids.manager}`, ["agent", "hidden"]],
      [`?person=agent:${agent}`, ["agent"]],
      [`?person=agent:${agent}&person=${ids.owner}`, ["agent", "old"]],
      ["?art=restored", ["restored"]],
      [`?ort=${place.hidden}`, ["hidden"]],
      ["?kanal=api", ["agent"]],
      [`?bis=${daysAgo(30)}`, ["old"]],
      [`?von=${daysAgo(30)}`, ["agent", "hidden", "restored"]],
      ["?zeit=7", ["agent", "hidden", "restored"]],
      [`?art=deleted&ort=${place.open}&kanal=app`, ["old"]],
      [`?suche=angebot&person=${ids.manager}`, []],
    ] as const) {
      expect(await shown(query), query).toEqual(expected);
    }
  });

  it("opens one line from a link, however old", async () => {
    const text = await html(`?vorgang=${line.old}`);
    expect(text).toContain(`„${task.old}“`);
    expect(text).not.toContain(`„${task.agent}“`);
    expect(text).toContain("Alle Vorgänge");
    expect(text).toContain('aria-expanded="true"');
    expect(text).toContain("App, angemeldet als Konto owner");
  });

  it("ignores values in the address that are none", async () => {
    const junk =
      "?person=x&person=agent:1&art=nichts&ort=1&kanal=fax&zeit=immer&von=2027-13-45&bis=x&suche=%00";
    expect(await shown(junk)).toHaveLength(4);
    await html("?von=0001-01-01&bis=9999-12-31");
    for (const id of ["nope", randomUUID()]) {
      expect(await html(`?vorgang=${id}`)).toContain("Vorgang nicht gefunden");
    }
  });

  it("loads further lines and contents", async () => {
    admin(`WITH e AS (
  INSERT INTO app.audit_entry (line_id, line_key, starts_line, workspace_id, action, actor, account_id, channel,
                               object_kind, is_final, objects, at)
  SELECT gen_random_uuid(), gen_random_uuid(), true, '${ws.own}', 'exported', 'person', '${ids.owner}', 'app',
         'page', false, 1, now() - n * interval '1 minute' FROM generate_series(1, ${LINES_PER_PAGE + 3}) n
  RETURNING id, workspace_id)
INSERT INTO app.audit_item (entry_id, workspace_id, object_id, title, title_id)
  SELECT e.id, e.workspace_id, gen_random_uuid(), 'Blatt', gen_random_uuid() FROM e;`);
    const actor = { accountId: ids.owner };
    const state = { ...EMPTY_STATE, filters: { art: ["exported"] } };
    const read = (after: string | null) =>
      readLines(actor, ws.own, state, new Date().toISOString(), "UTC", after);
    const first = (await read(null))!;
    expect(first.items).toHaveLength(LINES_PER_PAGE);
    const rest = (await read(first.next))!;
    expect(rest.items).toHaveLength(3);
    expect(rest.next).toBeNull();
    expect(await read("nonsense")).toBeNull();
    expect(await html("?art=exported")).toContain("Ältere Einträge laden");
    const contents = await readContents(actor, ws.own, line.agent, null);
    expect(contents?.items).toMatchObject([{ name: task.agent }]);
  });
});

describe("who does not see a place", () => {
  it("finds its name in no line, detail, filter or source", async () => {
    for (const query of [
      "",
      `?vorgang=${line.hidden}`,
      "?suche=kuendigung",
      "?kanal=app&art=deleted",
    ]) {
      const text = await html(query, "admin");
      expect(text, query).not.toContain(HIDDEN);
      expect(text, query).not.toContain(task.hidden);
      expect(text, query).not.toContain(place.hidden);
    }
    const linked = await html(`?vorgang=${line.hidden}`, "admin");
    expect(linked).toContain("Keine Berechtigung");
    expect(linked).toContain("hat eine Aufgabe gelöscht");
    // As for a place that does not exist.
    expect(await shown(`?ort=${place.hidden}`, "admin")).toEqual([]);
    const contents = await readContents(
      { accountId: ids.admin },
      ws.own,
      line.hidden,
      null,
    );
    expect(contents?.items).toMatchObject([{ name: "Keine Berechtigung" }]);
    expect(JSON.stringify(contents)).not.toContain(task.hidden);
  });

  it.each<Name>(["member", "plain", "stranger", "outsider"])(
    "gets nothing at all as %s",
    async (who) => {
      for (const query of ["", `?vorgang=${line.agent}`]) {
        const response = await get(query, who);
        expect(response.status, query).toBe(404);
        expect(await response.text()).not.toContain(task.agent);
      }
      const actor = { accountId: ids[who] };
      expect(await readContents(actor, ws.own, line.agent, null)).toBeNull();
      expect(
        await readLines(
          actor,
          ws.own,
          EMPTY_STATE,
          new Date().toISOString(),
          "UTC",
          null,
        ),
      ).toBeNull();
    },
  );
});
