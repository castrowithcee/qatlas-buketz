import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { actionId, callAction, formOf, postForm, type Entered } from "./forms";
import {
  call,
  ids,
  ok,
  setUp,
  sql,
  tearDown,
  team,
  ws,
  type Name,
} from "./persoenlicher-bereich-daten";
import { baseUrl, compose } from "./stack";

// The pages of projects in a personal area, used the way a browser without JavaScript uses them.
const cookies = {} as Record<Name, string>;
const entry = `/workspaces/${ws.own}/persoenlich`;
const projects = `/workspaces/${ws.own}/projekte`;
let area = "";
let project = "";
let path = "";
let task = "";

const get = (address: string, who: Name) =>
  fetch(new URL(address, baseUrl), {
    headers: { Cookie: cookies[who] },
    redirect: "manual",
  });
/** Without scripts and the comments React puts between texts. */
async function html(address: string, who: Name = "member"): Promise<string> {
  const response = await get(address, who);
  expect(response.status, `${who} ${address}`).toBe(200);
  return (await response.text())
    .replace(/<script[\s\S]*?<\/script>/g, "")
    .replace(/<!-- -->/g, "");
}
function form(source: string, ...markers: string[]) {
  const found = source
    .match(/<form[^>]*>[\s\S]*?<\/form>/g)
    ?.find((candidate) => markers.every((m) => candidate.includes(m)));
  expect(found, `form with ${markers.join(", ")}`).toBeDefined();
  return formOf(found!, markers[0]!);
}
async function send(
  address: string,
  fields: ReturnType<typeof form>,
  entered: Entered = {},
  who: Name = "member",
) {
  const response = await postForm(address, cookies[who], fields, entered);
  return (await response.text()).replace(/<!-- -->/g, "");
}
const current = (source: string, href: string) =>
  (source.match(/<a [^>]*>/g) ?? []).some(
    (tag) => tag.includes(`href="${href}"`) && tag.includes("aria-current"),
  );
const email = (who: Name) =>
  sql(`SELECT email FROM app.auth_user WHERE id = '${ids[who]}'`);

async function invite(who: Name) {
  const members = `${path}/einstellungen/personen`;
  const prepared = await send(
    members,
    form(await html(members), 'name="who"'),
    { who: email(who) },
  );
  expect(prepared).toContain("erhält Zugriff.");
  expect(await send(members, form(prepared, "Zugriff bestätigen"))).toContain(
    "Person hinzugefügt.",
  );
}

beforeAll(async () => {
  setUp();
  const secret = compose([
    "exec",
    "-T",
    "app",
    "printenv",
    "BETTER_AUTH_SECRET",
  ]).trim();
  const sessions = (Object.keys(ids) as Name[]).map((n) => {
    const token = randomBytes(24).toString("hex");
    const signature = createHmac("sha256", secret)
      .update(token)
      .digest("base64");
    cookies[n] =
      `qatlas-one.session_token=${encodeURIComponent(`${token}.${signature}`)}`;
    return `('${randomUUID()}', now() + interval '1 hour', '${token}', now(), '${ids[n]}')`;
  });
  sql(
    `INSERT INTO app.auth_session (id, expires_at, token, updated_at, user_id) VALUES ${sessions.join(",")}`,
  );
});

afterAll(tearDown);

describe("an own project", () => {
  it("is created from the area and listed there, not with those of the team", async () => {
    const opened = await get(entry, "member");
    expect(opened.status).toBe(200);
    await send(entry, form(await opened.text(), 'name="workspaceId"'));
    area = `${entry}/${sql(`SELECT id FROM app.personal WHERE owner_id = '${ids.member}'`)}`;
    const empty = await html(area);
    expect(empty).toContain("Noch keine Projekte.");

    const id = await actionId(area, cookies.member, "createOwnProjectAction");
    const created = await fetch(new URL(area, baseUrl), {
      method: "POST",
      headers: {
        Origin: new URL(baseUrl).origin,
        Cookie: cookies.member,
        "Next-Action": id,
        Accept: "text/x-component",
        "Content-Type": "text/plain;charset=UTF-8",
      },
      body: JSON.stringify([ws.own, "Gartenhaus"]),
    });
    expect(created.status).toBe(200);
    project = sql(`SELECT id FROM app.project WHERE name = 'Gartenhaus'`);
    path = `${projects}/${project}`;

    const overview = await html(area);
    expect(overview).toContain("Gartenhaus");
    expect(overview).toContain("Offen");
    expect(overview).toContain(`href="${path}"`);
    expect(await html(projects)).not.toContain(`>Gartenhaus<`);
  });

  it("has all pages of a project, which belong to the personal area", async () => {
    const tasks = await html(path);
    expect(tasks).toContain("Zurück zum persönlichen Bereich");
    expect(tasks).not.toContain("Zurück zu den Projekten");
    expect(tasks).toContain(`href="${area}"`);
    expect(current(tasks, entry)).toBe(true);
    expect(current(tasks, projects)).toBe(false);
    for (const page of ["/dokumentation", "/einstellungen"]) {
      expect(await html(path + page)).toContain("Persönlich");
    }
    const members = await html(`${path}/einstellungen/personen`);
    expect(members).not.toContain("Verantwortliche Gruppe");
    expect(members).not.toContain("E-Mail-Adresse oder Gruppe");
    expect(members).toContain("Eigentümer");
  });

  it("is reached by whoever is invited, also a guest, without the area", async () => {
    await invite("friend");
    await invite("guest");
    for (const who of ["friend", "guest"] as const) {
      expect(await html("/hinweise", who), who).toContain(`href="${entry}"`);
      const list = await html(entry, who);
      expect(list, who).toContain("Mit dir geteilte Projekte");
      expect(list, who).toContain("von Konto member");
      const page = await html(path, who);
      expect(page, who).toContain("Persönlich von Konto member");
      expect((await get(area, who)).status, who).toBe(404);
    }
  });

  it("is unknown to everybody else, like a made-up one", async () => {
    const made = `${projects}/${randomUUID()}`;
    for (const who of ["owner", "admin", "colleague", "instance"] as const) {
      for (const address of [
        path,
        `${path}/dokumentation`,
        `${path}/einstellungen`,
        `${path}/einstellungen/personen`,
        made,
      ]) {
        const response = await get(address, who);
        expect(response.status, `${who} ${address}`).toBe(404);
        expect(await response.text()).not.toContain("Gartenhaus");
      }
    }
    for (const who of ["owner", "admin", "colleague"] as const) {
      for (const address of ["/hinweise", projects, "/konto/tokens"]) {
        // With the scripts: what the form of a token offers is there alone.
        const response = await get(address, who);
        expect(response.status, `${who} ${address}`).toBe(200);
        expect(await response.text(), `${who} ${address}`).not.toContain(
          "Gartenhaus",
        );
      }
    }
  });

  it("has its tasks in Meine Aufgaben, told apart from those of the team", async () => {
    task = (
      await ok(
        call("member", "POST", `/projects/${project}/tasks`, {
          title: "Dielen ölen",
          assignee: ids.member,
        }),
        201,
      )
    ).id;
    const mine = await html(`/workspaces/${ws.own}/aufgaben`);
    expect(mine).toContain("Dielen ölen");
    expect(mine).toContain("Gartenhaus");
    const tokens = await get("/konto/tokens", "member");
    expect(await tokens.text()).toContain("Gartenhaus");
  });

  it("shows who sees a task before it goes to a project of the team", async () => {
    const version = sql(`SELECT version FROM app.task WHERE id = '${task}'`);
    const answer = await callAction(
      path,
      cookies.member,
      formOf(await html(path), "data-project-move"),
      { projectId: project, taskId: task, targetId: team.project, version },
    );
    expect(answer).toContain('"status":"preview"');
    expect(answer).toContain("Konto owner");
    expect(answer).toContain("Konto colleague");
    expect(
      sql(`SELECT project_id FROM app.task_project WHERE task_id = '${task}'`),
    ).toBe(project);
  });
});
