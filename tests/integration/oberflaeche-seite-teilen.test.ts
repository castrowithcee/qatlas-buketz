import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { callByName, callWithValues } from "./forms";
import {
  admin,
  call,
  ids,
  newPage,
  ok,
  roleId,
  setUp,
  sql,
  team,
  tearDown,
  ws,
  type Name,
} from "./persoenlicher-bereich-daten";
import { baseUrl, compose } from "./stack";

// The sheet that shares a page and the views of who it is shared with, through the pages and server
// actions of the app. The owner of the workspace manages the teamspace; member and colleague edit in
// it, friend and guest are in no place.
const cookies = {} as Record<Name, string>;
const run = randomBytes(4).toString("hex");
const place = `/workspaces/${ws.own}/wissen/${team.teamspace}`;
const shared = `/workspaces/${ws.own}/geteilt`;
const titles = { page: `Angebot ${run}`, below: `Preise ${run}` };
const roles = { read: "", edit: "" };
let page = "";
let below = "";

const get = (path: string, who: Name) =>
  fetch(new URL(path, baseUrl), {
    headers: { Cookie: cookies[who] },
    redirect: "manual",
  });
async function html(path: string, who: Name): Promise<string> {
  const response = await get(path, who);
  expect(response.status, `${who} ${path}`).toBe(200);
  return response.text();
}
const email = (who: Name) =>
  sql(`SELECT email FROM app.auth_user WHERE id = '${ids[who]}'`);
const act = (action: string, who: Name, input: unknown, path = place) =>
  callWithValues(action, path, cookies[who], [input]);
const share = (
  who: string,
  { by = "owner" as Name, roleId = roles.edit, subpages = false } = {},
) => act("sharePageAction", by, { pageId: page, who, roleId, subpages });
const shareOf = (who: Name) =>
  sql(
    `SELECT id || ' ' || version FROM app.page_share WHERE page_id = '${page}' AND user_id = '${ids[who]}'`,
  );
const sharesOfPage = () =>
  sql(`SELECT count(*) FROM app.page_share WHERE page_id = '${page}'`);

beforeAll(async () => {
  setUp();
  roles.read = roleId("project_viewer");
  roles.edit = roleId("project_editor");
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
  admin(
    `INSERT INTO app.auth_session (id, expires_at, token, updated_at, user_id) VALUES ${sessions.join(",")};`,
  );
  const add = async (title: string, parentId: string) =>
    (
      await ok(
        call("colleague", "POST", `/teamspaces/${team.teamspace}/pages`, {
          ...newPage(title, `Inhalt von ${title}.`),
          parentId,
        }),
        201,
      )
    ).id;
  page = await add(titles.page, team.page);
  below = await add(titles.below, page);
});
afterAll(tearDown);

describe("sharing a page in the interface", () => {
  it("is offered to who manages the place", async () => {
    const answer = await share(` ${email("friend").toUpperCase()} `);
    expect(answer).toContain("Konto friend findet die Seite jetzt unter");
    expect(answer).toContain(email("friend"));
    expect(await share(email("friend"))).toContain("schon freigegeben");
    expect(await share(email("owner"))).toContain("Das bist du selbst");
    expect(await share("Unbekannte Gruppe")).toContain(
      "gültige E-Mail-Adresse",
    );
    // The owner of this test has not set up a second factor.
    expect(await share(`fremd-${run}@qatlas-one.test`)).toContain(
      "Zwei-Faktor-Anmeldung",
    );
    expect(await share(email("colleague"), { roleId: roles.read })).toContain(
      "schon an ihrem Ort",
    );
    expect(sharesOfPage()).toBe("2");
  });

  it("tells and changes nothing for everybody else", async () => {
    const [shareId, version] = shareOf("friend").split(" ");
    const known = { pageId: page, shareId, version: Number(version) };
    for (const who of [
      "member",
      "colleague",
      "admin",
      "friend",
      "guest",
      "outsider",
      "instance",
    ] as const) {
      const answers = [
        await callWithValues("loadSharesAction", "/hinweise", cookies[who], [
          page,
        ]),
        await act("endShareAction", who, known, "/hinweise"),
        await act(
          "changeShareAction",
          who,
          { ...known, roleId: roles.read },
          "/hinweise",
        ),
        await act(
          "sharePageAction",
          who,
          {
            pageId: page,
            who: email("guest"),
            roleId: roles.read,
            subpages: true,
          },
          "/hinweise",
        ),
      ];
      for (const answer of answers) {
        expect(answer, who).toContain("nicht mehr teilen");
        expect(answer, who).toContain('"list":null');
        expect(answer, who).not.toContain(email("friend"));
      }
    }
    expect(shareOf("friend")).toBe(`${shareId} ${version}`);
    expect(sharesOfPage()).toBe("2");
  });

  it("changes a share only as it was seen", async () => {
    const [shareId, version] = shareOf("friend").split(" ");
    const change = (version: number) =>
      act("changeShareAction", "owner", {
        pageId: page,
        shareId,
        version,
        subpages: true,
      });
    expect(await change(Number(version))).toContain("Freigabe geändert.");
    expect(await change(Number(version))).toContain(
      "wurde inzwischen geändert",
    );
  });
});

describe("a page that is shared with the account", () => {
  it("is found without a word about its place", async () => {
    await share(email("guest"), { roleId: roles.read });
    for (const who of ["friend", "guest"] as const) {
      const home = await get("/", who);
      expect(home.status).toBe(307);
      expect(home.headers.get("location")).toContain(shared);
      const views = [
        await html(shared, who),
        await html(`/workspaces/${ws.own}/wissen`, who),
        await html(`${shared}/${page}`, who),
      ];
      for (const view of views) {
        expect(view, who).toContain(titles.page);
        for (const hidden of [
          "Handbuch",
          "Teamseite",
          team.teamspace,
          team.page,
        ]) {
          expect(view, who).not.toContain(hidden);
        }
      }
      expect((await get(`${place}/seiten/${page}`, who)).status).toBe(404);
    }
    expect(await html(`/workspaces/${ws.own}/wissen`, "guest")).not.toContain(
      "noch keine Teamspaces",
    );
  });

  it("shows its subpages and the way up only as far as they are shared", async () => {
    const all = await html(`${shared}/${page}`, "friend");
    expect(all).toContain(`href="${shared}/${below}"`);
    const way = await html(`${shared}/${below}`, "friend");
    expect(way).toContain(`href="${shared}/${page}"`);
    expect(way).not.toContain(team.page);
    expect(await html(`${shared}/${page}`, "guest")).not.toContain(
      titles.below,
    );
    expect((await get(`${shared}/${below}`, "guest")).status).toBe(404);
    const other = `/workspaces/${ws.other}/geteilt/${page}`;
    expect((await get(other, "friend")).status).toBe(404);
  });

  it("leads those who see the place to the page there, and nobody else", async () => {
    const theirs = await get(`${shared}/${page}`, "member");
    expect(theirs.status).toBe(307);
    expect(theirs.headers.get("location")).toContain(`${place}/seiten/${page}`);
    for (const who of ["outsider", "instance"] as const) {
      expect((await get(`${shared}/${page}`, who)).status).toBe(404);
      expect((await get(shared, who)).status).toBe(404);
    }
  });

  it("gets another title from who may edit it, and from nobody who reads", async () => {
    const { version } = await ok(
      call("friend", "GET", `/shared-pages/${page}`),
    );
    const rename = (who: Name, title: string) =>
      act(
        "renameSharedPageAction",
        who,
        { pageId: page, version, title },
        `${shared}/${page}`,
      );
    const next = `Offerte ${run}`;
    expect(await rename("guest", next)).toContain("nur noch lesen");
    expect(await rename("outsider", next)).toContain("gibt es nicht mehr");
    expect(await rename("friend", next)).toContain("umbenannt.");
    expect(await rename("friend", titles.page)).toContain(
      `Die Seite heißt inzwischen „${next}“`,
    );
    titles.page = next;
  });
});

describe("moving a shared page", () => {
  const target = team.project;
  const move = (who: Name, intent: string, seen = "") =>
    callByName("pageAction", place, cookies[who], [
      ["workspaceId", ws.own],
      ["teamspaceId", team.teamspace],
      ["pageId", page],
      ["version", sql(`SELECT version FROM app.page WHERE id = '${page}'`)],
      ["targetId", target],
      ["intent", intent],
      ["seen", seen],
    ]);
  const seenIn = (answer: string) =>
    JSON.parse(answer.match(/"seen":("(?:[^"\\]|\\.)*")/)![1]!) as string;

  it("names the ending shares to who manages them and counts them for others", async () => {
    const all = await move("owner", "preview");
    expect(all).toContain('"endingShares":{"total":3,"shares":[{');
    expect(all).toContain("Konto friend");
    // A drop asks as well.
    expect(await move("owner", "drop")).toContain('"status":"preview"');
    const some = await move("colleague", "preview");
    expect(some).toContain('"endingShares":{"total":3,"shares":[]}');
    expect(some).not.toContain("Konto friend");
  });

  it("names them as well before a deleted page comes back elsewhere", async () => {
    const version = () =>
      sql(`SELECT version FROM app.page WHERE id = '${page}'`);
    await ok(
      call("colleague", "DELETE", `/pages/${page}`, undefined, {
        "If-Match": version(),
      }),
    );
    expect((await get(`${shared}/${page}`, "friend")).status).toBe(404);
    const preview = await act(
      "previewRestoreAction",
      "owner",
      {
        kind: "page",
        id: page,
        workspaceId: ws.own,
        version: Number(version()),
        targetId: target,
      },
      "/papierkorb",
    );
    expect(preview).toContain('"endingShares":{"total":3');
    expect(preview).toContain("Konto friend");
    await ok(
      call("colleague", "POST", `/pages/${page}/restore`, {
        version: Number(version()),
      }),
    );
    expect(await html(`${shared}/${page}`, "friend")).toContain(titles.page);
  });

  it("asks again when a share came since, and ends them all", async () => {
    const seen = seenIn(await move("owner", "preview"));
    const [shareId, version] = shareOf("guest").split(" ");
    expect(
      await act("endShareAction", "owner", {
        pageId: page,
        shareId,
        version: Number(version),
      }),
    ).toContain("Zugriff entzogen.");
    expect((await get(`${shared}/${page}`, "guest")).status).toBe(404);
    const again = await move("owner", "relocate", seen);
    expect(again).toContain("Seit der Vorschau hat sich etwas geändert.");
    expect(sharesOfPage()).toBe("2");
    expect(await move("owner", "relocate", seenIn(again))).toContain(
      '"status":"done"',
    );
    expect(sharesOfPage()).toBe("0");
    expect((await get(`${shared}/${page}`, "friend")).status).toBe(404);
    expect(await html("/hinweise", "friend")).not.toContain(shared);
  });
});
