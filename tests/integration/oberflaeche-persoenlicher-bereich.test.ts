import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  callByName,
  callWithValues,
  formOf,
  postForm,
  type Entered,
} from "./forms";
import {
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
import { baseUrl, compose } from "./stack";
import { visible } from "./visible";

// The pages of a personal area with their server actions, used the way a browser without
// JavaScript uses them.
const cookies = {} as Record<Name, string>;
const entry = `/workspaces/${ws.own}/persoenlich`;
let area = "";

const get = (path: string, who: Name) =>
  fetch(new URL(path, baseUrl), {
    headers: { Cookie: cookies[who] },
    redirect: "manual",
  });
async function html(path: string, who: Name = "member"): Promise<string> {
  const response = await get(path, who);
  expect(response.status, `${who} ${path}`).toBe(200);
  return response.text();
}
function form(source: string, ...markers: string[]) {
  const found = source
    .match(/<form[^>]*>[\s\S]*?<\/form>/g)
    ?.find((candidate) => markers.every((m) => candidate.includes(m)));
  expect(found, `form with ${markers.join(", ")}`).toBeDefined();
  return formOf(found!, markers[0]!);
}
async function send(
  path: string,
  fields: ReturnType<typeof form>,
  entered: Entered = {},
  who: Name = "member",
) {
  const response = await postForm(path, cookies[who], fields, entered);
  return {
    status: response.status,
    location: response.headers.get("location"),
    html: await response.text(),
  };
}
const areas = () =>
  sql(`SELECT count(*) FROM app.personal WHERE owner_id = '${ids.member}'`);
const email = (who: Name) =>
  sql(`SELECT email FROM app.auth_user WHERE id = '${ids[who]}'`);

beforeAll(() => {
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

describe("the personal area", () => {
  it("arises only when it is opened, not when its address is read", async () => {
    expect(await html("/hinweise")).toContain(`href="${entry}"`);
    const first = await html(entry);
    expect(first).toContain("Bereich öffnen");
    expect(areas()).toBe("0");
    const opened = await send(entry, form(first, 'name="workspaceId"'));
    expect(opened.status).toBe(303);
    expect(areas()).toBe("1");
    area = opened.location!.replace(/^https?:\/\/[^/]+/, "");
    const again = await get(entry, "member");
    expect(again.status).toBe(307);
    expect(again.headers.get("location")).toContain(area);

    const page = await html(area);
    expect(page).toContain("Diesen Bereich siehst nur du und wen du einlädst.");
    expect(page).toContain("Was gilt hier?");
    expect(visible(page)).toContain("Anlegen");
    expect(visible(page)).not.toContain("Seiten importieren");
    expect(page).toContain(`href="${area}/dateien"`);
    expect(await html(`${area}/dateien`)).toContain("Noch keine Dateien");
  });

  it("invites a person, who sees it with its name and nothing to manage", async () => {
    const members = `${area}/einstellungen/personen`;
    const prepared = await send(
      members,
      form(await html(members), 'name="who"'),
      { who: email("friend") },
    );
    expect(prepared.html).toContain("erhält Zugriff.");
    const added = await send(
      members,
      form(prepared.html, "Zugriff bestätigen"),
    );
    expect(added.html).toContain("Person hinzugefügt.");

    expect(await html(area, "friend")).toContain("hat dich eingeladen.");
    const seen = await html(members, "friend");
    expect(seen).toContain("Konto member");
    expect(seen).not.toContain('name="who"');
    expect(seen).not.toContain(email("member"));
  });

  const addPage = (who: Name) =>
    callWithValues("createPageAction", "/hinweise", cookies[who], [
      {
        workspaceId: ws.own,
        place: { kind: "personal", id: area.split("/").at(-1) },
        parentId: null,
      },
    ]);

  it("takes a new page of its owner only, without a title", async () => {
    const answer = await addPage("member");
    const id = answer.match(/"pageId":"([^"]+)"/)![1]!;
    expect(sql(`SELECT title FROM app.page WHERE id = '${id}'`)).toBe(
      "Ohne Titel",
    );
    expect(await addPage("colleague")).toContain('"status":"refused"');
  });

  it("is not found for everybody else, like a made-up one", async () => {
    const made = `${entry}/${randomUUID()}`;
    for (const who of ["owner", "admin", "colleague", "instance"] as const) {
      for (const path of [
        area,
        `${area}/einstellungen/personen`,
        `${area}/seiten/neu`,
        `${area}/dateien`,
        made,
      ]) {
        const response = await get(path, who);
        expect(response.status, `${who} ${path}`).toBe(404);
        expect(await response.text()).not.toContain("Konto member");
      }
    }
    expect(await html("/hinweise", "owner")).not.toContain(area);
  });

  it("has no entry and no page for a guest", async () => {
    expect(await html("/hinweise", "guest")).not.toContain(`href="${entry}"`);
    expect((await get(entry, "guest")).status).toBe(404);
  });

  it("asks again when the confirmation of a move is out of date", async () => {
    const id = area.split("/").at(-1)!;
    const path = `/workspaces/${ws.own}/wissen/${team.teamspace}`;
    const version = sql(
      `SELECT version FROM app.page WHERE id = '${team.page}'`,
    );
    const move = (intent: string, seen = "") =>
      callByName("pageAction", path, cookies.member, [
        ["workspaceId", ws.own],
        ["teamspaceId", team.teamspace],
        ["pageId", team.page],
        ["version", version],
        ["targetId", id],
        ["intent", intent],
        ["seen", seen],
      ]);
    // Whoever only edits there copies.
    for (const intent of ["preview", "relocate"]) {
      expect(await move(intent, "old")).toContain('"status":"copy"');
    }
    setRole("member", "project_manager", team.teamspace);
    const preview = await move("preview");
    expect(preview).toContain('"losingReaders":[{');
    expect(preview).toContain("Konto colleague");
    expect(await move("relocate", "old")).toContain(
      "Seit der Vorschau hat sich etwas geändert.",
    );
    expect(sql(`SELECT place_id FROM app.page WHERE id = '${team.page}'`)).toBe(
      team.teamspace,
    );
  });

  it("is read only while its owner may not have one, and says so to both", async () => {
    const become = (key: string) =>
      sql(
        `UPDATE app.workspace_member SET role_id = ${role(key)} WHERE workspace_id = '${ws.own}' AND user_id = '${ids.member}'`,
      );
    become("guest");
    try {
      for (const who of ["member", "friend"] as const) {
        const page = await html(area, who);
        expect(page, who).toContain("nur lesbar");
        expect(visible(page), who).not.toContain("Anlegen");
      }
      // The address of the former form only leads on.
      expect((await get(`${area}/seiten/neu`, "member")).status).toBe(307);
      expect(await addPage("member")).toContain('"status":"refused"');
    } finally {
      become("member");
    }
    expect(await html(area)).not.toContain("nur lesbar");
  });
});
