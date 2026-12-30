import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  at,
  attach,
  file,
  folder,
  folderIs,
  foreign,
  hidden,
  ids,
  names,
  project,
  run,
  second,
  setUp,
  sql,
  task,
  tearDown,
  teamspace,
  whereIs,
  ws,
  type Name,
} from "./dateiablage-daten";
import { callWithValues } from "./forms";
import { baseUrl, compose } from "./stack";

// The pages of files with their server action, as the browser uses them. Everything belongs to this
// run and is removed with SQL.

const cookies = {} as Record<Name, string>;

const all = `/workspaces/${ws.own}/dateien`;
const inProject = `/workspaces/${ws.own}/projekte/${project}/dateien`;
const inSecond = `/workspaces/${ws.own}/projekte/${second}/dateien`;
const inTeamspace = `/workspaces/${ws.own}/wissen/${teamspace}/dateien`;

const get = (path: string, who: Name) =>
  fetch(new URL(path, baseUrl), {
    headers: { Cookie: cookies[who] },
    redirect: "manual",
  });
async function html(path: string, who: Name = "editor"): Promise<string> {
  const response = await get(path, who);
  expect(response.status, `${who} ${path}`).toBe(200);
  return response.text();
}
async function gone(path: string, ...accounts: Name[]) {
  for (const who of accounts) {
    expect((await get(path, who)).status, `${who} ${path}`).toBe(404);
  }
}
const act = (request: object, who: Name = "editor") =>
  callWithValues("fileAction", all, cookies[who], [request]);
const DONE = '"status":"done"';
const REFUSED = '"status":"refused"';

const plan = `Plan ${run}.pdf`;
const secret = `Geheim ${run}.txt`;
const note = `Notiz ${run}.txt`;
const made = {} as Record<
  "folder" | "plan" | "secret" | "note" | "foreign",
  string
>;

beforeAll(async () => {
  setUp();
  const key = compose([
    "exec",
    "-T",
    "app",
    "printenv",
    "BETTER_AUTH_SECRET",
  ]).trim();
  const sessions = names.map((n) => {
    const token = randomBytes(24).toString("hex");
    const signature = createHmac("sha256", key).update(token).digest("base64");
    cookies[n] =
      `qatlas-one.session_token=${encodeURIComponent(`${token}.${signature}`)}`;
    return `('${randomUUID()}', now() + interval '1 hour', '${token}', now(), '${ids[n]}')`;
  });
  sql(
    `INSERT INTO app.auth_session (id, expires_at, token, updated_at, user_id) VALUES ${sessions.join(",")};`,
  );
  made.folder = (await folder(`Verträge ${run}`)).id;
  made.plan = file(plan, { folder: made.folder });
  made.secret = file(secret, { place: hidden });
  made.note = file(note, { place: teamspace });
});
afterAll(tearDown);

describe("the pages of files", () => {
  it("show everybody the files of their places alone", async () => {
    const top = await html(all);
    expect(top).toContain(`Verträge ${run}`);
    expect(top).toContain(note);
    expect(top).not.toContain(secret);
    // The hidden place in the filter is like an unknown one: nothing is narrowed down.
    const narrowed = await html(`${all}?ort=${hidden}`);
    expect(narrowed).toContain(note);
    expect(narrowed).not.toContain(secret);
    expect(await html(`${all}?ort=${project}`)).not.toContain(note);

    const reader = await html(all, "reader");
    expect(reader).toContain(note);
    expect(reader).not.toContain(`Verträge ${run}`);
    expect(await html(all, "viewer")).not.toContain(note);
    await gone(all, "outsider", "stranger");
  });

  it("open a folder and a file in the place and in all of the workspace", async () => {
    for (const base of [all, inProject]) {
      const inside = await html(`${base}/ordner/${made.folder}`);
      expect(inside).toContain(plan);
      expect(inside).toContain(`${base}/${made.plan}"`);
      const opened = await html(`${base}/${made.plan}`);
      expect(opened).toContain(`/api/v1/files/${made.plan}/content`);
      expect(opened).toContain(`href="${base}/ordner/${made.folder}"`);
    }
    // The head and the tabs of the place stay.
    expect(await html(`${inProject}/${made.plan}`)).toContain(
      'aria-label="Projektbereiche"',
    );
    expect(await html(`${inTeamspace}/${made.note}`)).toContain(
      'aria-label="Bereiche des Teamspace"',
    );
  });

  it("are nowhere for whoever does not see the place, and not at another one", async () => {
    for (const base of [all, inProject]) {
      for (const path of [
        `${base}/${made.plan}`,
        `${base}/ordner/${made.folder}`,
      ]) {
        await gone(path, "reader", "outsider", "stranger");
      }
    }
    await gone(`${all}/${made.secret}`, "editor", "viewer");
    for (const path of [
      `${inSecond}/${made.plan}`,
      `${inSecond}/ordner/${made.folder}`,
      `${inTeamspace}/${made.plan}`,
      `/workspaces/${ws.other}/dateien/${made.plan}`,
      `/workspaces/${ws.other}/projekte/${foreign}/dateien/${made.plan}`,
      `${all}/keine-id`,
      `${all}/ordner/${made.plan}`,
    ]) {
      await gone(path, "editor", "outsider");
    }
  });

  it("offer a reader nothing to change", async () => {
    const opened = await html(`${inProject}/${made.plan}`, "viewer");
    expect(opened).toContain("Herunterladen");
    expect(opened).not.toContain("Neue Version</");
    expect(await html(`${inProject}/${made.plan}`)).toContain("Neue Version</");
  });

  it("name the visible uses and only count the others", async () => {
    const used = file(`Genutzt ${run}.txt`);
    const both = await task(project, hidden);
    await attach(both, used);
    const opened = await html(`${all}/${used}`);
    expect(opened).toContain(
      `/workspaces/${ws.own}/projekte/${project}/aufgaben/${both.id}`,
    );
  });

  it("load further parts, and what comes behind them", async () => {
    const full = (await folder(`Voll ${run}`)).id;
    sql(`INSERT INTO app.file_folder (workspace_id, place_id, parent_id, name, created_by)
  SELECT '${ws.own}', '${project}', '${full}', 'Teil ' || lpad(n::text, 4, '0'), '${ids.editor}'
    FROM generate_series(1, 120) n;`);
    const path = `${inProject}/ordner/${full}`;
    const first = await html(path);
    expect(first).toContain("Teil 0100");
    expect(first).not.toContain("Teil 0101");
    expect(first).toContain("?seiten=2");
    const both = await html(`${path}?seiten=2`);
    expect(both).toContain("Teil 0120");
    expect(both).not.toContain("Weitere laden");
    expect(await html(inProject)).toContain("100 oder mehr Einträge");
  });
});

describe("the action of files", () => {
  const item = (id: string, kind = "file") => ({ kind, id });
  const spot = (id: string, folderId: string | null = null) => ({
    kind: id === teamspace ? "teamspace" : "project",
    id,
    folderId,
  });
  const nameOf = (id: string) =>
    sql(`SELECT name FROM app.file WHERE id = '${id}'`);

  it("refuses everything to whoever may not edit", async () => {
    const kept = file(`Bleibt ${run}.txt`);
    for (const who of ["viewer", "reader", "outsider", "stranger"] as const) {
      for (const request of [
        {
          intent: "rename",
          item: item(kept),
          name: "x",
          base: `Bleibt ${run}.txt`,
        },
        { intent: "remove", item: item(kept) },
        { intent: "remove", item: item(made.folder, "folder") },
        { intent: "restore", ids: [kept] },
        { intent: "preview", items: [item(kept)], target: spot(project) },
        { intent: "move", items: [item(kept)], target: spot(second) },
        {
          intent: "folder",
          place: { kind: "project", id: project },
          parentId: null,
          name: `Fremd ${run}`,
        },
      ]) {
        const answer = await act(request, who);
        expect(answer, `${who} ${request.intent}`).toContain(REFUSED);
        // The answer brings the page along, which shows it to whoever sees the project.
        if (who !== "viewer") expect(answer).not.toContain(kept);
      }
    }
    expect(whereIs(kept)).toBe(at(project));
    expect(nameOf(kept)).toBe(`Bleibt ${run}.txt`);
    expect(
      sql(
        `SELECT count(*) FROM app.file_folder WHERE name = 'Fremd ${run}' OR id = '${made.folder}'`,
      ),
    ).toBe("1");
  });

  it("refuses what is no request, and a base of the wrong kind", async () => {
    for (const request of [
      {},
      { intent: "remove", item: { kind: "page", id: made.plan } },
      { intent: "restore", ids: ["x"] },
      { intent: "rename", item: item(made.plan), name: "x", base: 1 },
      {
        intent: "rename",
        item: item(made.folder, "folder"),
        name: "x",
        base: "1",
      },
    ]) {
      expect(await act(request)).toContain("unvollständig");
    }
  });

  it("renames on the name that was seen", async () => {
    const id = file(`Alt ${run}.txt`);
    const rename = (name: string, base: string) =>
      act({ intent: "rename", item: item(id), name, base });
    expect(await rename(`Neu ${run}.txt`, `Alt ${run}.txt`)).toContain(DONE);
    const late = await rename("Zu spät.txt", `Alt ${run}.txt`);
    expect(late).toContain(REFUSED);
    expect(late).toContain(`"base":"Neu ${run}.txt"`);
    expect(await rename("a/b", `Neu ${run}.txt`)).toContain("Schrägstrich");
    expect(nameOf(id)).toBe(`Neu ${run}.txt`);
  });

  it("moves elsewhere only after what it changes was confirmed, and back", async () => {
    const id = file(`Umzug ${run}.txt`, { folder: made.folder });
    const move = (more: object) =>
      act({
        intent: "move",
        items: [item(id)],
        target: spot(teamspace),
        ...more,
      });
    const preview = await move({});
    expect(preview).toContain('"status":"preview"');
    expect(preview).toContain('"losesAccess":true');
    expect(await move({ seen: "x" })).toContain("Seit der Vorschau");
    expect(whereIs(id)).toBe(at(project, made.folder));
    const seen = /"seen":"([^"]+)"/.exec(preview)![1];
    expect(await move({ seen })).toContain(DONE);
    expect(whereIs(id)).toBe(at(teamspace));

    const back = {
      intent: "back",
      items: [{ ...item(id), from: spot(project, made.folder) }],
      target: spot(teamspace),
    };
    expect(await act(back)).toContain(DONE);
    expect(whereIs(id)).toBe(at(project, made.folder));
    // It is not there any more, so nothing is taken back a second time.
    expect(await act(back)).toContain("weiter verschoben");
  });

  it("orders inside of a place at once, but no folder into itself", async () => {
    const outer = (await folder(`Außen ${run}`)).id;
    const inner = (await folder(`Innen ${run}`, { parentId: outer })).id;
    const into = (id: string, target: string) =>
      act({
        intent: "move",
        items: [item(id, "folder")],
        target: spot(project, target),
      });
    expect(await into(outer, inner)).toContain("in sich selbst");
    expect(await into(inner, made.folder)).toContain(DONE);
    expect(folderIs(inner)).toBe(at(project, made.folder));
  });

  it("names the tasks that hold a file back", async () => {
    const id = file(`Anhang ${run}.txt`);
    await attach(await task(project), id);
    const answer = await act({
      intent: "preview",
      items: [item(id)],
      target: spot(teamspace),
    });
    expect(answer).toContain(REFUSED);
    expect(answer).toContain(`„Aufgabe ${run}“`);
  });

  it("deletes a used file only after its uses were confirmed, and restores it", async () => {
    const id = file(`Weg ${run}.txt`);
    await attach(await task(project), id);
    const remove = (more: object = {}) =>
      act({ intent: "remove", item: item(id), ...more });
    const asked = await remove();
    expect(asked).toContain('"status":"usages"');
    expect(asked).toContain(`Aufgabe ${run}`);
    const seen = /"seen":"([^"]+)"/.exec(asked)![1];
    expect(await remove({ seen })).toContain(DONE);
    await gone(`${all}/${id}`, "editor");
    expect(await act({ intent: "restore", ids: [id] })).toContain(DONE);
    expect(await html(`${all}/${id}`)).toContain(`Weg ${run}.txt`);
  });

  it("deletes a folder only once it is empty", async () => {
    const id = (await folder(`Leer ${run}`)).id;
    const inside = file(`Drin ${run}.txt`, { folder: id });
    const remove = () => act({ intent: "remove", item: item(id, "folder") });
    expect(await remove()).toContain("nicht leer");
    expect(await act({ intent: "remove", item: item(inside) })).toContain(DONE);
    expect(await remove()).toContain(DONE);
    await gone(`${all}/ordner/${id}`, "editor");
  });
});
