import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { EmbeddedApp } from "@/app/(base-app)/workspaces/[id]/apps/[appId]/einbettung/request";
import {
  changeBaseApp,
  createBaseApp,
  deleteBaseApp,
  endAppAccess,
  getBaseApp,
  giveAppAccess,
  publishBaseApp,
  restoreBaseApp,
  saveBaseAppDraft,
  type AppGrant,
} from "@/lib/apps";
import { findAppsForPage } from "@/lib/apps/on-page";
import { baseAppEmbeddedPath } from "@/lib/auth/routes";
import { createBase } from "@/lib/bases";
import type { PageArchiveManifest } from "@/lib/export/page-format";
import { createBlockId } from "@/lib/pages/format/ids";
import { publish } from "@/lib/shares";
import { got } from "./bases-papierkorb-daten";
import { newOwnBase } from "./bases-persoenlich-daten";
import {
  acting,
  actor,
  admin,
  call,
  ids,
  newPage,
  ok,
  role,
  setUp,
  sql,
  tearDown,
  team,
  tokens,
  ws,
  type Doc,
  type Name,
} from "./persoenlicher-bereich-daten";
import { baseUrl, compose, waitFor } from "./stack";
import { unpacked } from "./unpacked";

// An app that a page shows. The page lies in the teamspace of the team. The owner of the workspace manages the base of
// the app, the admin only sees that base, and member and friend have access to the app alone, of whom the friend sees
// no page of the team. Everybody else learns from the page that there is a block, and not a word more.
vi.mock("@/lib/db", async () => import("./psql-db"));

const run = randomBytes(4).toString("hex");
const owner = actor("owner");
const NAME = `Lager${run}`;
const LATER = `Nur für andere ${run}`;
const NO_ACCESS = "Keine Berechtigung";
const start = createBlockId();
const second = createBlockId();
/** A page of the app that only the friend and whoever manages the base get. */
const later = createBlockId();
const pageOf = (id: string, name: string, visibleTo?: string[]) => ({
  ...{ id, name, kind: "free", blocks: [] },
  ...(visibleTo && { visibleTo }),
});
let base: string;
let app: string;
let page: Doc;
let grant: AppGrant;

const embed = (id = app, first?: string) =>
  `::app[x]{app="${id}"${first ? ` start="${first}"` : ""}}`;
const create = (title: string, content: string, who: Name = "member") =>
  call(
    who,
    "POST",
    `/teamspaces/${team.teamspace}/pages`,
    newPage(title, content),
  );
async function contentOf(who: Name, format = "markdown", id = page.id) {
  const response = await call(
    who,
    "GET",
    `/pages/${id}/content?format=${format}`,
  );
  const text = await response.text();
  expect(response.status, text).toBe(200);
  return { text, revision: response.headers.get("etag")! };
}
const htmlOf = async (who: Name) => (await contentOf(who, "html")).text;
const put = (who: Name, revision: string, content: string, at = "/pages") =>
  call(who, "PUT", `${at}/${page.id}/content`, content, {
    "Content-Type": "text/markdown",
    "If-Match": revision,
  });
const leaksIn = (text: string) =>
  [NAME, app, start, second, later, LATER, base].filter((it) =>
    text.includes(it),
  );
const followed = async (id: string) =>
  expect(
    await waitFor(
      async () =>
        sql(
          `SELECT count(*) FROM app.job WHERE type = 'page_content' AND key = '${id}' AND status IN ('queued', 'running')`,
        ),
      (count) => count === "0",
      60_000,
      200,
    ),
  ).toBe("0");
const versionOf = (id = app) =>
  Number(sql(`SELECT version FROM app.base_app WHERE id = '${id}'`));

let secret: string;
const cookies = new Map<Name, string>();
/** The cookie of a session, as the app signs it. */
function cookieOf(who: Name): string {
  const known = cookies.get(who);
  if (known) return known;
  secret ??= compose([
    "exec",
    "-T",
    "app",
    "printenv",
    "BETTER_AUTH_SECRET",
  ]).trim();
  const session = randomBytes(24).toString("hex");
  admin(
    `INSERT INTO app.auth_session (id, expires_at, token, updated_at, user_id) VALUES ('${randomUUID()}', now() + interval '1 hour', '${session}', now(), '${ids[who]}');`,
  );
  const signature = createHmac("sha256", secret)
    .update(session)
    .digest("base64");
  const cookie = `qatlas-one.session_token=${encodeURIComponent(`${session}.${signature}`)}`;
  cookies.set(who, cookie);
  return cookie;
}
/** What the block asks for in the window of the account. */
async function shown(who: Name, id = app, workspace = ws.own) {
  const response = await fetch(
    new URL(baseAppEmbeddedPath(workspace, id), baseUrl),
    { headers: { Cookie: cookieOf(who) }, redirect: "manual" },
  );
  const text = await response.text();
  return response.ok
    ? (JSON.parse(text) as EmbeddedApp)
    : { status: response.status, text };
}
const refused = { status: 404, text: JSON.stringify({ error: "not_found" }) };
const pagesShown = async (who: Name) => {
  const found = await shown(who);
  return "app" in found ? found.app.pages.map(({ id }) => id) : found;
};
/** Those that see the page and may not open the app, and those that see neither. */
const WITHOUT_ACCESS: Name[] = ["colleague"];
const WITHOUT_PAGE: Name[] = ["guest", "outsider", "instance"];

beforeAll(async () => {
  setUp();
  base = got(
    await createBase(owner, ws.own, { name: `Geheim ${run}` }),
    "created",
  ).base.id;
  admin(`INSERT INTO app.place_member (place_id, workspace_id, kind, user_id, role_id) VALUES
  ('${base}', '${ws.own}', 'base', '${ids.admin}', ${role("project_viewer")});`);
  const pages = [pageOf(start, "Start"), pageOf(second, "Zweite")];
  app = got(
    await createBaseApp(owner, base, {
      ...{ name: NAME, icon: "warehouse", color: "#2e7d4f" },
      document: { version: 1, pages },
    }),
    "created",
  ).app.id;
  got(await publishBaseApp(owner, base, app, { version: 1 }), "published");
  const give = async (who: Name) =>
    got(
      await giveAppAccess(owner, base, app, {
        holder: { accountId: ids[who] },
        level: "view",
      }),
      "granted",
    ).grant;
  grant = await give("member");
  const other = await give("friend");
  const saved = got(
    await saveBaseAppDraft(owner, base, app, {
      version: 1,
      document: {
        version: 1,
        pages: [...pages, pageOf(later, LATER, [other.id])],
      },
    }),
    "saved",
  );
  got(
    await publishBaseApp(owner, base, app, { version: saved.draft.version }),
    "published",
  );
  page = await ok(create("Mit App", `Davor\n\n${embed(app, second)}`), 201);
  await followed(page.id);
}, 120_000);
afterAll(tearDown);

describe("an app on a page", () => {
  it("is named with its address to who may open it, also to who does not see its base", async () => {
    const { text } = await contentOf("member");
    expect(text).toMatch(
      new RegExp(
        `^::app\\[${NAME}\\]\\{#\\w+ app="${app}" start="${second}"\\}$`,
        "m",
      ),
    );
    for (const who of ["member", "admin"] as const) {
      const html = await htmlOf(who);
      expect(html, who).toContain(`href="/a/${app}"`);
      expect(html, who).toContain(NAME);
      expect(html, who).not.toContain(base);
    }
  });

  it("tells who may not open it nothing, and nobody else reads the page", async () => {
    for (const who of WITHOUT_ACCESS) {
      expect(leaksIn(await htmlOf(who)), who).toEqual([]);
      expect(await htmlOf(who)).toContain(`App: ${NO_ACCESS}`);
      // Markdown and JSON are sent back to change the page, so they keep what the block names.
      for (const format of ["markdown", "json"]) {
        const { text } = await contentOf(who, format);
        expect(leaksIn(text), format).toEqual([app, second]);
      }
    }
    for (const who of ["friend", ...WITHOUT_PAGE] as const) {
      const response = await call(who, "GET", `/pages/${page.id}/content`);
      expect(response.status, who).toBe(404);
    }
  });

  it("opens by the access of the reader alone, with the pages that are for them", async () => {
    expect(await shown("member")).toEqual({
      app: expect.objectContaining({
        id: app,
        workspaceId: ws.own,
        name: NAME,
        canEdit: false,
      }),
      address: app,
      account: { id: ids.member, name: "Konto member" },
    });
    expect(await pagesShown("member")).toEqual([start, second]);
    // Only sees the base, and gets what is there for everybody.
    expect(await pagesShown("admin")).toEqual([start, second]);
    expect(await pagesShown("friend")).toEqual([start, second, later]);
    expect(await pagesShown("owner")).toEqual([start, second, later]);
    for (const who of [...WITHOUT_ACCESS, ...WITHOUT_PAGE]) {
      expect(await shown(who), who).toEqual(refused);
      expect(await shown(who, randomUUID()), who).toEqual(refused);
    }
    // Never under another workspace, not even one of the reader.
    expect(await shown("member", app, ws.other)).toEqual(refused);
    expect(await shown("outsider", app, ws.other)).toEqual(refused);
  });

  it("is embedded only by who may open it, and refused like one that does not exist", async () => {
    const refusal = async (who: Name, id: string) => {
      const answer = await create("Neu", embed(id), who);
      expect(answer.status, who).toBe(400);
      return (await answer.text()).replaceAll(id, "ID");
    };
    const unknown = await refusal("colleague", randomUUID());
    expect(await refusal("colleague", app)).toEqual(unknown);

    // Not published, and one of another workspace that the author manages.
    const draft = got(
      await createBaseApp(owner, base, {
        name: `Entwurf ${run}`,
        document: { version: 1, pages: [] },
      }),
      "created",
    ).app.id;
    admin(
      `INSERT INTO app.workspace_member (workspace_id, user_id, role_id) VALUES ('${ws.other}', '${ids.member}', ${role("member")});`,
    );
    const elsewhere = got(
      await createBase(actor("member"), ws.other, { name: "Nebenan" }),
      "created",
    ).base.id;
    const foreign = got(
      await createBaseApp(actor("member"), elsewhere, {
        name: `Nebenan ${run}`,
        document: { version: 1, pages: [pageOf(start, "Start")] },
      }),
      "created",
    ).app.id;
    got(
      await publishBaseApp(actor("member"), elsewhere, foreign, { version: 1 }),
      "published",
    );
    for (const id of [draft, foreign]) {
      expect(await refusal("member", id)).toEqual(unknown);
    }

    const found = async (who: Name, text: string) =>
      (await findAppsForPage(actor(who), page.id, text))?.map(({ id }) => id);
    expect(await found("member", "")).toEqual([app]);
    expect(await found("member", run.toUpperCase())).toEqual([app]);
    expect(await found("member", "gibt es nicht")).toEqual([]);
    expect(await found("admin", NAME)).toEqual([app]);
    expect(await found("colleague", "")).toEqual([]);
    for (const who of WITHOUT_PAGE) {
      expect(await found(who, ""), who).toBeUndefined();
    }
    // A base keeps somebody who manages it.
    admin(`INSERT INTO app.place_member (place_id, workspace_id, kind, user_id, role_id) VALUES
  ('${elsewhere}', '${ws.other}', 'base', '${ids.outsider}', ${role("project_manager")});
DELETE FROM app.workspace_member WHERE workspace_id = '${ws.other}' AND user_id = '${ids.member}';`);
  });

  it("keeps a page of the app that the reader does not get, and does not tell of it", async () => {
    const { text, revision } = await contentOf("member");
    // Only the app itself is checked, as with the view of a base.
    await ok(put("member", revision, text.replace(second, later)));
    const { text: after } = await contentOf("colleague");
    expect(after).toContain(`app="${app}" start="${later}"`);
    expect(await pagesShown("member")).toEqual([start, second]);
    for (const who of ["member", "admin", "colleague"] as const) {
      expect(await htmlOf(who), who).not.toContain(later);
    }
    expect(
      acting(
        "member",
        `SELECT array_to_string(pages, ' ') FROM app.apps_on_page('${team.teamspace}', ARRAY['${app}']::uuid[]);`,
      ).trim(),
    ).toBe(`${start} ${second}`);
  });

  it("stays when an agent edits the page that may not open it", async () => {
    const { text, revision } = await contentOf("colleague");
    await ok(put("colleague", revision, text.replace("Davor", "Vorher")));
    const { text: after } = await contentOf("member");
    expect(after).toContain("Vorher");
    expect(after).toContain(`app="${app}" start="${later}"`);
  });
});

describe("a page with an app that leaves the workspace", () => {
  it("names the app to who may open it, and nothing within it", async () => {
    const archiveOf = async (who: Name) => {
      const response = await call(
        who,
        "GET",
        `/pages/${page.id}/export/archive`,
      );
      expect(response.status).toBe(200);
      const entries = await unpacked(Buffer.from(await response.arrayBuffer()));
      return {
        html: entries.get("pages/page-1/page.html")!.toString(),
        manifest: JSON.parse(
          entries.get("manifest.json")!.toString(),
        ) as PageArchiveManifest,
        everything: [...entries.values()].map(String).join("\n"),
      };
    };
    const own = await archiveOf("member");
    expect(own.html).toContain(NAME);
    expect(leaksIn(own.everything)).toEqual([NAME]);
    expect(own.manifest.outside).toEqual([
      { id: "outside-1", kind: "app", title: NAME },
    ]);
    const other = await archiveOf("colleague");
    expect(leaksIn(other.everything)).toEqual([]);
    expect(other.html).toContain(NO_ACCESS);
    expect(other.manifest).toMatchObject({ outside: [], hiddenReferences: 1 });
  });

  it("hides it on a public page, for who is signed in as well", async () => {
    const result = await publish(owner, { kind: "page", id: page.id });
    if (result.status !== "published") throw new Error(result.status);
    await followed(page.id);
    for (const who of [undefined, "member"] as const) {
      const response = await fetch(new URL(result.share.path, baseUrl), {
        headers: {
          "X-Forwarded-For": "10.78.4.5",
          ...(who && {
            Authorization: `Bearer ${tokens[who].token}`,
            Cookie: cookieOf(who),
          }),
        },
      });
      const html = await response.text();
      expect(response.status).toBe(200);
      expect(html).toContain("Nicht öffentlich");
      expect(leaksIn(html)).toEqual([]);
    }
  });

  it("shows it on a shared page only to who may open the app itself", async () => {
    admin(`INSERT INTO app.page_share (id, page_id, place_id, workspace_id, user_id, role_id) VALUES
  ('${randomUUID()}', '${page.id}', '${team.teamspace}', '${ws.own}', '${ids.guest}', ${role("project_editor")}),
  ('${randomUUID()}', '${page.id}', '${team.teamspace}', '${ws.own}', '${ids.friend}', ${role("project_viewer")});`);
    const read = async (who: Name, format: string) => {
      const response = await call(
        who,
        "GET",
        `/shared-pages/${page.id}/content?format=${format}`,
      );
      expect(response.status).toBe(200);
      return {
        text: await response.text(),
        revision: response.headers.get("etag")!,
      };
    };
    expect((await read("friend", "html")).text).toContain(NAME);
    expect(leaksIn((await read("guest", "html")).text)).toEqual([]);
    const { text, revision } = await read("guest", "markdown");
    expect(leaksIn(text)).toEqual([]);
    // What was hidden comes back as it was, the page of the app included.
    await ok(
      put(
        "guest",
        revision,
        text.replace("Vorher", "Vom Gast"),
        "/shared-pages",
      ),
    );
    const { text: after } = await contentOf("member");
    expect(after).toContain("Vom Gast");
    expect(after).toContain(`app="${app}" start="${later}"`);
  });
});

describe("an app that goes away", () => {
  const isHiddenFrom = async (who: Name) => {
    expect(await htmlOf(who), who).toContain(`App: ${NO_ACCESS}`);
    expect(leaksIn(await htmlOf(who)), who).toEqual([]);
    expect(await shown(who), who).toEqual(refused);
  };

  it("follows its name and address, and is gone at once without access", async () => {
    const address = `lager-${run}`;
    got(
      await changeBaseApp(owner, base, app, { version: versionOf(), address }),
      "changed",
    );
    expect(await htmlOf("member")).toContain(`href="/a/${address}"`);
    expect(await shown("member")).toMatchObject({ address });

    got(await endAppAccess(owner, base, app, grant.id, grant.version), "ended");
    await isHiddenFrom("member");
    expect(await htmlOf("admin")).toContain(NAME);
  });

  it("is hidden in the trash like one that was never there, and told as deleted for good", async () => {
    got(await deleteBaseApp(owner, base, app, versionOf()), "deleted");
    for (const who of ["member", "admin", "colleague"] as const) {
      await isHiddenFrom(who);
    }
    expect(await shown("owner")).toEqual(refused);
    got(await restoreBaseApp(owner, base, app, versionOf()), "restored");
    expect(await htmlOf("admin")).toContain(NAME);
    expect((await getBaseApp(owner, base, app))?.name).toBe(NAME);

    sql(`DELETE FROM app.base_app WHERE id = '${app}'`);
    for (const who of ["member", "admin", "colleague"] as const) {
      expect(await htmlOf(who), who).toContain("App: Gelöscht");
      expect(leaksIn(await htmlOf(who)), who).toEqual([]);
      expect(await shown(who), who).toEqual(refused);
    }
    // Nobody learns that there was one that was never published, or one in a personal area.
    const seen = (who: Name) =>
      acting(who, "SELECT string_agg(id::text, ' ') FROM app.purged;").trim();
    expect(seen("colleague")).toContain(app);
    expect(seen("outsider")).not.toContain(app);
    const own = await newOwnBase(actor("member"), `Eigene ${run}`);
    const left: string[] = [];
    for (const [at, by, isPublished] of [
      [base, owner, false],
      [own, actor("member"), true],
    ] as const) {
      const { id } = got(
        await createBaseApp(by, at, {
          name: `Weg ${run}`,
          document: { version: 1, pages: [pageOf(start, "Start")] },
        }),
        "created",
      ).app;
      if (isPublished) {
        got(await publishBaseApp(by, at, id, { version: 1 }), "published");
      }
      sql(`DELETE FROM app.base_app WHERE id = '${id}'`);
      left.push(id);
    }
    for (const id of left) {
      for (const who of ["colleague", "owner", "outsider"] as const) {
        expect(seen(who), who).not.toContain(id);
      }
    }
  });
});
