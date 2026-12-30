import { createHmac, randomBytes, randomInt, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  pagePath,
  projectPath,
  sharedPagePath,
  taskPath,
} from "@/lib/auth/routes";
import {
  changeProject,
  createOwnProject,
  type ProjectChange,
} from "@/lib/projects";
import { publish, readSharedTitles, sharePageWithAccount } from "@/lib/shares";
import { readProjectTargetTitles, readTextTargetTitles } from "@/lib/tasks";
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
  team,
  tearDown,
  ws,
  type Doc,
  type Name,
} from "./persoenlicher-bereich-daten";
import { baseUrl, compose, waitFor } from "./stack";

// Short ids in a page, a description and a comment, as different readers get them. The member sees
// everything here, the colleague not the project of the hidden customer. What is shown comes from the
// pages of the app, the operations run in this process through psql-db.ts.
vi.mock("@/lib/db", async () => import("./psql-db"));

type Task = Doc & { shortId: string };
const run = randomBytes(4).toString("hex");
const cookies = {} as Record<Name, string>;
const secret = `Geheimsache ${run}`;
const project = { open: "", hidden: "", twice: "", own: "", other: "" };
const task = {} as Record<keyof typeof project, Task>;
/** With an id that everybody finds, one of the hidden project and one that was never given. */
let written = "";
let content = "";
let place = {} as Task;
let page = "";

function newProject(name: string, people: Name[], workspace = ws.own): string {
  const id = randomUUID();
  admin(`INSERT INTO app.project (id, workspace_id, name) VALUES ('${id}', '${workspace}', '${name}');
INSERT INTO app.place_member (place_id, workspace_id, kind, user_id, role_id) VALUES
  ${people.map((n) => `('${id}', '${workspace}', 'project', '${ids[n]}', ${role("project_manager")})`).join(",")};`);
  return id;
}
const newTask = (at: string, title: string, description = "") =>
  ok<Task>(
    call("member", "POST", `/projects/${at}/tasks`, { title, description }),
    201,
  );
async function html(path: string, who?: Name): Promise<string> {
  const response = await fetch(new URL(path, baseUrl), {
    headers: {
      ...(who
        ? { Cookie: cookies[who] }
        : // So that no other test has used up its requests.
          { "X-Forwarded-For": `10.79.${randomInt(256)}.${randomInt(256)}` }),
    },
  });
  expect(response.status, `${who} ${path}`).toBe(200);
  return response.text();
}
/** The short ids that are links, with their addresses. */
const linksIn = (text: string) =>
  [...text.matchAll(/<a ([^<>]*data-kind="task"[^<>]*)>([^<>]+)<\/a>/g)].map(
    ([, attributes, shortId]) =>
      `${shortId} ${/href="([^"]*)"/.exec(attributes!)?.[1]}`,
  );
const linkTo = (it: keyof typeof task, shortId = task[it].shortId) =>
  `${shortId} ${taskPath(ws.own, project[it], task[it].id)}`;
async function change(what: Omit<ProjectChange, "version">): Promise<void> {
  const version = Number(
    sql(`SELECT version FROM app.project WHERE id = '${project.open}'`),
  );
  expect(
    await changeProject(actor("member"), project.open, { ...what, version }),
  ).toMatchObject({ status: "changed" });
}
const asTargets = (...shortIds: string[]) =>
  shortIds.map((id) => ({ kind: "short_id" as const, id }));

beforeAll(async () => {
  setUp();
  const key = compose([
    "exec",
    "-T",
    "app",
    "printenv",
    "BETTER_AUTH_SECRET",
  ]).trim();
  const sessions = (Object.keys(ids) as Name[]).map((n) => {
    const value = randomBytes(24).toString("hex");
    const signature = createHmac("sha256", key).update(value).digest("base64");
    cookies[n] =
      `qatlas-one.session_token=${encodeURIComponent(`${value}.${signature}`)}`;
    return `('${randomUUID()}', now() + interval '1 hour', '${value}', now(), '${ids[n]}')`;
  });
  admin(`INSERT INTO app.auth_session (id, expires_at, token, updated_at, user_id) VALUES ${sessions.join(",")};
INSERT INTO app.auth_two_factor (secret, backup_codes, user_id, verified) VALUES ('s', 'b', '${ids.owner}', true);
UPDATE app.auth_user SET two_factor_enabled = true WHERE id = '${ids.owner}';
INSERT INTO app.workspace_member (workspace_id, user_id, role_id) VALUES ('${ws.other}', '${ids.member}', ${role("member")});`);

  project.open = newProject("Werkstatt", ["member", "colleague", "friend"]);
  project.hidden = newProject("Geheimer Kunde", ["member"]);
  project.twice = newProject("Fahrrad", ["member", "colleague"]);
  project.other = newProject("Nebenan", ["member"], ws.other);
  const own = await createOwnProject(actor("member"), ws.own, "Fahrrad");
  if (own.status !== "created") throw new Error(own.status);
  project.own = own.project.id;
  for (const at of Object.keys(project) as (keyof typeof project)[]) {
    task[at] = await newTask(
      project[at],
      at === "hidden" ? secret : `Aufgabe ${at}`,
    );
  }
  expect(task.own.shortId).toBe(task.twice.shortId);

  const unknown = task.hidden.shortId.replace(/\d+$/, "99");
  written = `${task.open.shortId} ${task.hidden.shortId} ${unknown} ${task.twice.shortId} ${task.other.shortId}`;
  content = `Zu ${written}, \`${task.open.shortId}\` und X-${task.open.shortId}.`;
  place = await newTask(project.open, "Hier steht es", content);
  await ok(
    call("member", "POST", `/tasks/${place.id}/comments`, {
      body: `Kommentar zu ${written}`,
    }),
    201,
  );
  page = (
    await ok(
      call(
        "member",
        "POST",
        `/teamspaces/${team.teamspace}/pages`,
        newPage(`Text ${run}`, content),
      ),
      201,
    )
  ).id;
});
afterAll(tearDown);

describe("a short id in a text", () => {
  const inPlace = () =>
    pagePath(ws.own, { kind: "teamspace", id: team.teamspace }, page);

  it("is a link on a page for who sees the one task it means", async () => {
    const [forMember, forColleague] = [
      await html(inPlace(), "member"),
      await html(inPlace(), "colleague"),
    ];
    // Two projects of the member have the same code, one of them is their own.
    expect(linksIn(forMember)).toEqual([linkTo("open"), linkTo("hidden")]);
    expect(forMember).toContain(secret);
    expect(linksIn(forColleague)).toEqual([linkTo("open"), linkTo("twice")]);
    expect(forColleague).not.toContain(secret);
    expect(forColleague).not.toContain(task.hidden.id);
    expect(forColleague).not.toContain(project.hidden);
  });

  it("is a link in a description and a comment", async () => {
    const path = taskPath(ws.own, project.open, place.id);
    /** All links, which stand in both texts. */
    const inBoth = (text: string) => {
      const links = linksIn(text);
      const [first, ...others] = text.split("Kommentar zu ");
      expect(linksIn(first!)).not.toEqual([]);
      expect(linksIn(others.join())).not.toEqual([]);
      return [...new Set(links)];
    };
    expect(inBoth(await html(path, "member"))).toEqual([
      linkTo("open"),
      linkTo("hidden"),
    ]);
    const forColleague = await html(path, "colleague");
    expect(inBoth(forColleague)).toEqual([linkTo("open"), linkTo("twice")]);
    expect(forColleague).not.toContain(secret);
    expect(forColleague).not.toContain(task.hidden.id);
  });

  it("is a link in the description of a project", async () => {
    await change({ description: `Mit ${task.open.shortId}` });
    expect(
      linksIn(
        await html(
          `${projectPath(ws.own, project.open)}/einstellungen`,
          "friend",
        ),
      ),
    ).toEqual([linkTo("open")]);
  });

  it("stays the text it is in every format of the API", async () => {
    const read = async (format: string) =>
      (
        await call("member", "GET", `/pages/${page}/content?format=${format}`)
      ).text();
    expect(await read("markdown")).toBe(`${content}\n`);
    for (const format of ["html", "json"]) {
      const text = await read(format);
      expect(text).toContain(`Zu ${written}, `);
      expect(text).not.toContain(task.open.id);
    }
    expect(await ok(call("member", "GET", `/tasks/${place.id}`))).toMatchObject(
      { description: content },
    );
  });

  it("tells the browser nothing about one that is hidden, unknown or means several", async () => {
    const found = async (n: Name, text: string) =>
      (await readTextTargetTitles(actor(n), place.id, [text])).map(
        ({ kind, id, title }) => `${kind} ${id} ${title}`,
      );
    const hidden = task.hidden.shortId;
    expect(await found("colleague", hidden)).toEqual([]);
    expect(await found("colleague", hidden.replace(/\d+$/, "99"))).toEqual([]);
    expect(await found("member", task.twice.shortId)).toEqual([]);
    expect(await found("member", hidden)).toEqual([
      `short_id ${hidden} ${secret}`,
    ]);
    expect(await found("guest", task.open.shortId)).toEqual([]);
  });

  it("only means a task of the workspace of its text", async () => {
    const found = async (at: string, shortId: string) =>
      (
        await readProjectTargetTitles(
          actor("member"),
          at,
          asTargets(shortId, shortId.toLowerCase().split("-")[1]!),
        )
      ).map(({ title }) => title);
    expect(await found(project.open, task.open.shortId)).toEqual([
      "Aufgabe open",
    ]);
    expect(await found(project.open, task.other.shortId)).toEqual([]);
    expect(await found(project.other, task.open.shortId)).toEqual([]);
    expect(await found(project.other, task.other.shortId)).toEqual([
      "Aufgabe other",
    ]);
  });

  it("is a link on a shared page only for who sees the task anyway", async () => {
    for (const n of ["friend", "guest"] as const) {
      const shared = await sharePageWithAccount(actor("owner"), page, ids[n], {
        roleId: roleId("project_viewer"),
        subpages: false,
      });
      expect(shared.status).toBe("shared");
    }
    const path = sharedPagePath(ws.own, page);
    // The friend sees the project, but not the teamspace the page lies in.
    expect(linksIn(await html(path, "friend"))).toEqual([linkTo("open")]);
    const forGuest = await html(path, "guest");
    expect(forGuest).toContain(task.open.shortId);
    expect(linksIn(forGuest)).toEqual([]);
    expect(forGuest).not.toContain(task.open.id);
    const asked = asTargets(task.open.shortId, task.hidden.shortId);
    expect(await readSharedTitles(actor("guest"), page, asked)).toEqual([]);
    expect(await readSharedTitles(actor("friend"), page, asked)).toMatchObject([
      { kind: "short_id", id: task.open.shortId },
    ]);
  });

  it("is text on a public page", async () => {
    const published = await publish(actor("owner"), { kind: "page", id: page });
    if (published.status !== "published") throw new Error(published.status);
    // A job stores what is public of a new page.
    const text = await waitFor(
      () => html(published.share.path),
      (it) => it.includes(written),
      30_000,
      250,
    );
    expect(text).toContain(`Zu ${written}, `);
    expect(linksIn(text)).toEqual([]);
    for (const it of Object.values(task)) expect(text).not.toContain(it.id);
    expect(text).not.toContain(secret);
  });

  it("leads on to the task under a former code and where numbers are not shown", async () => {
    await change({ code: "NEU9", hidesShortIds: true });
    expect(linksIn(await html(inPlace(), "colleague"))).toEqual([
      linkTo("open"),
      linkTo("twice"),
    ]);
  });
});
