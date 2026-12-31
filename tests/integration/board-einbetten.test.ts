import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { openClient } from "@/collab/test-client";
import type { PageArchiveManifest } from "@/lib/export/page-format";
import { getLinkOverview } from "@/lib/links";
import { findLinkTargets } from "@/lib/links/targets";
import { COLLAB_CLOSE } from "@/lib/pages/collab-protocol";
import { FORMAT_VERSION } from "@/lib/pages/format/types";
import { publish } from "@/lib/shares";
import {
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

// A board that a page shows. The page lies in the teamspace of the team, the board in one that only the
// member and the friend see; the owner of the workspace reaches it. Everybody else learns from the
// page that there is a block, and not a word more, on none of the ways a page is read.
vi.mock("@/lib/db", async () => import("./psql-db"));

const run = randomBytes(4).toString("hex");
const NAME = `Ablauf${run}`;
const DRAWN = `Kasten${run}`;
const PLACE = `Verborgen${run}`;
const NO_ACCESS = "Keine Berechtigung";
const hiddenPlace = randomUUID();
let board: Doc;
let page: Doc;
let session: string;

const embed = (id: string) => `::board[x]{board="${id}"}`;
const newBoard = (name: string, place = `/teamspaces/${hiddenPlace}`) =>
  ok(call("member", "POST", `${place}/boards`, { name }), 201);
const create = (title: string, content: string, who: Name = "member") =>
  call(
    who,
    "POST",
    `/teamspaces/${team.teamspace}/pages`,
    newPage(title, content),
  );
async function contentOf(id: string, who: Name, format = "markdown") {
  const response = await call(
    who,
    "GET",
    `/pages/${id}/content?format=${format}`,
  );
  const text = await response.text();
  expect(response.status, text).toBe(200);
  return { text, revision: response.headers.get("etag")! };
}
const put = (id: string, who: Name, revision: string, content: string) =>
  call(who, "PUT", `/pages/${id}/content`, content, {
    "Content-Type": "text/markdown",
    "If-Match": revision,
  });
/** What must not reach anybody who does not see the board. */
const leaksIn = (text: string, of = board) =>
  [NAME, DRAWN, PLACE, of.id].filter((it) => text.includes(it));
/** Markdown and JSON are sent back to change the page, so they keep the id of every target. */
const leaksBesideId = (text: string) =>
  leaksIn(text).filter((it) => it !== board.id);
const links = (path: string, who: Name) =>
  ok<{ data: { kind: string; id: string }[]; hidden: number }>(
    call(who, "GET", `${path}/links?limit=100`),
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
async function archiveOf(id: string, who: Name) {
  const response = await call(who, "GET", `/pages/${id}/export/archive`);
  expect(response.status).toBe(200);
  const entries = await unpacked(Buffer.from(await response.arrayBuffer()));
  return {
    html: entries.get("pages/page-1/page.html")!.toString(),
    manifest: JSON.parse(
      entries.get("manifest.json")!.toString(),
    ) as PageArchiveManifest,
    everything: [...entries.values()].map(String).join("\n"),
  };
}

beforeAll(async () => {
  setUp();
  session = randomBytes(24).toString("hex");
  admin(`INSERT INTO app.teamspace (id, workspace_id, name) VALUES ('${hiddenPlace}', '${ws.own}', '${PLACE}');
INSERT INTO app.place_member (place_id, workspace_id, kind, user_id, role_id) VALUES
  ('${hiddenPlace}', '${ws.own}', 'teamspace', '${ids.member}', ${role("project_editor")}),
  ('${hiddenPlace}', '${ws.own}', 'teamspace', '${ids.friend}', ${role("project_viewer")});
INSERT INTO app.auth_session (id, expires_at, token, updated_at, user_id)
  VALUES ('${randomUUID()}', now() + interval '1 hour', '${session}', now(), '${ids.colleague}');`);
  board = await newBoard(NAME);
  await ok(
    call("member", "POST", `/boards/${board.id}/elements`, {
      add: [
        { type: "rectangle", text: DRAWN, link: "https://example.org/weg" },
      ],
    }),
  );
  page = await ok(create("Mit Board", `Davor\n\n${embed(board.id)}`), 201);
  await followed(page.id);
});
afterAll(tearDown);

describe("a board on a page", () => {
  it("shows itself to who may see it", async () => {
    const { text: markdown } = await contentOf(page.id, "member");
    expect(markdown).toMatch(
      new RegExp(`^::board\\[${NAME}\\]\\{#\\w+ board="${board.id}"\\}$`, "m"),
    );
    const { text: html } = await contentOf(page.id, "member", "html");
    expect(html).toContain(`<p data-part="title">${NAME}</p>`);
    expect(html).toContain(PLACE);
    const [, address] = html.match(/<img src="([^"]*\/svg[^"]*)"/)!;
    const picture = await fetch(new URL(address!, baseUrl), {
      headers: { Authorization: `Bearer ${tokens.member.token}` },
    });
    expect(await picture.text()).toContain(DRAWN);
    // Another content has another address, so nobody sees an old picture.
    await ok(
      call("member", "POST", `/boards/${board.id}/elements`, {
        add: [{ type: "text", text: "mehr" }],
      }),
    );
    expect((await contentOf(page.id, "member", "html")).text).not.toContain(
      address,
    );
  });

  it("tells who does not see it nothing, and nobody else reads the page", async () => {
    for (const who of ["colleague", "admin"] as const) {
      for (const format of ["markdown", "html", "json"]) {
        const { text } = await contentOf(page.id, who, format);
        expect(
          format === "html" ? leaksIn(text) : leaksBesideId(text),
          `${who} ${format}`,
        ).toEqual([]);
        expect(text).toContain(format === "json" ? '"board"' : NO_ACCESS);
      }
      for (const path of ["", "/content", "/svg", "/links"]) {
        const known = await call(who, "GET", `/boards/${board.id}${path}`);
        expect(known.status, path).toBe(404);
        expect(await known.text()).toBe(
          await (
            await call(who, "GET", `/boards/${randomUUID()}${path}`)
          ).text(),
        );
      }
    }
    for (const who of ["guest", "outsider", "instance"] as const) {
      const response = await call(who, "GET", `/pages/${page.id}/content`);
      expect(response.status, who).toBe(404);
    }
  });

  it("stays when somebody edits the page who does not see it", async () => {
    const { text, revision } = await contentOf(page.id, "colleague");
    await ok(
      put(page.id, "colleague", revision, text.replace("Davor", "Vorher")),
    );
    const { text: after } = await contentOf(page.id, "member");
    expect(after).toContain("Vorher");
    expect(after).toContain(`board="${board.id}"`);
  });

  it("is embedded only by who sees it, and refused like one that does not exist", async () => {
    const own = await newBoard("Offen", `/projects/${team.project}`);
    const mine = await ok(create("Eigene", "Text", "colleague"), 201);
    const refusal = async (id: string) => {
      const { revision } = await contentOf(mine.id, "colleague");
      const answers = [
        await put(mine.id, "colleague", revision, embed(id)),
        await create("Neu", embed(id), "colleague"),
      ];
      return Promise.all(
        answers.map(async (it) => {
          expect(it.status).toBe(400);
          return (await it.text()).replaceAll(id, "ID");
        }),
      );
    };
    expect(await refusal(board.id)).toEqual(await refusal(randomUUID()));
    const { revision } = await contentOf(mine.id, "colleague");
    await ok(put(mine.id, "colleague", revision, embed(own.id)));

    // The choice in the editor and for a task names no other either.
    const found = async (who: Name, text: string) =>
      (
        await findLinkTargets(
          actor(who),
          { kind: "page", id: page.id },
          { text, kinds: ["board"], browse: true },
        )
      )?.map(({ id }) => id);
    expect(await found("member", NAME)).toEqual([board.id]);
    expect(await found("member", "")).toEqual(
      expect.arrayContaining([board.id, own.id]),
    );
    expect(await found("colleague", NAME)).toEqual([]);
    expect(await found("colleague", "")).not.toContain(board.id);
    expect(await found("outsider", "")).toBeUndefined();
  });

  it("counts among the links of both", async () => {
    const at = (who: Name) => links(`/pages/${page.id}`, who);
    expect((await at("member")).data).toMatchObject([
      { kind: "board", id: board.id, title: NAME },
    ]);
    expect(await at("colleague")).toMatchObject({ data: [], hidden: 1 });
    expect((await links(`/boards/${board.id}`, "member")).data).toMatchObject([
      { kind: "page", id: page.id },
    ]);
    // Who sees the board, but not the page.
    expect(await links(`/boards/${board.id}`, "friend")).toMatchObject({
      data: [],
      hidden: 1,
    });
  });
});

describe("a task and a board", () => {
  it("are linked with a picture, for who sees the board", async () => {
    const link = (who: Name) =>
      call(who, "PUT", `/tasks/${team.task}/links/board/${board.id}`);
    expect((await link("colleague")).status).toBe(404);
    expect((await link("member")).ok).toBe(true);
    const seen = async (who: Name) =>
      (await getLinkOverview(actor(who), "task", team.task, [
        "page",
        "board",
      ]))!;
    expect((await seen("member")).entries).toEqual([
      expect.objectContaining({
        kind: "board",
        id: board.id,
        title: NAME,
        manual: true,
        place: { kind: "teamspace", id: hiddenPlace, name: PLACE },
        picture: expect.stringMatching(
          new RegExp(`^/api/v1/boards/${board.id}/svg\\?v=\\d+-\\d+$`),
        ),
      }),
    ]);
    expect(await seen("colleague")).toMatchObject({ entries: [], hidden: 1 });
  });
});

describe("a board on a page that leaves the workspace", () => {
  it("is a picture in the archive of who sees it, without anything active", async () => {
    const { html, manifest } = await archiveOf(page.id, "member");
    const [, encoded] = html.match(
      /<img src="data:image\/svg\+xml;base64,([^"]+)"/,
    )!;
    const svg = Buffer.from(encoded!, "base64").toString();
    expect(svg).toContain(DRAWN);
    expect(svg).not.toMatch(/<script|<a[ >]|<image|example\.org|\son\w+=/);
    expect(html).not.toContain("/api/");
    expect(html).not.toContain(board.id);
    expect(manifest.outside).toEqual([
      { id: "outside-1", kind: "board", title: NAME },
    ]);

    const other = await archiveOf(page.id, "colleague");
    expect(leaksIn(other.everything)).toEqual([]);
    expect(other.html).toContain(NO_ACCESS);
    expect(other.html).not.toContain("<img");
    expect(other.manifest).toMatchObject({ outside: [], hiddenReferences: 1 });
  });

  it("stays hidden on a public page, for who is signed in as well", async () => {
    const result = await publish(actor("owner"), { kind: "page", id: page.id });
    if (result.status !== "published") throw new Error(result.status);
    await followed(page.id);
    for (const who of [undefined, "member"] as const) {
      const response = await fetch(new URL(result.share.path, baseUrl), {
        headers: {
          "X-Forwarded-For": "10.78.3.4",
          ...(who && { Authorization: `Bearer ${tokens[who].token}` }),
        },
      });
      const html = await response.text();
      expect(response.status).toBe(200);
      expect(html).toContain("Vorher");
      expect(html).toContain("Nicht öffentlich");
      expect(leaksIn(html)).toEqual([]);
      expect(html).not.toContain('data-block="board"');
    }
  });

  it("is shown on a shared page only to who sees the board itself", async () => {
    admin(`INSERT INTO app.page_share (id, page_id, place_id, workspace_id, user_id, role_id) VALUES
  ('${randomUUID()}', '${page.id}', '${team.teamspace}', '${ws.own}', '${ids.guest}', ${role("project_editor")}),
  ('${randomUUID()}', '${page.id}', '${team.teamspace}', '${ws.own}', '${ids.friend}', ${role("project_viewer")});`);
    const read = async (who: Name) => {
      const response = await call(
        who,
        "GET",
        `/shared-pages/${page.id}/content?format=html`,
      );
      expect(response.status).toBe(200);
      return response.text();
    };
    const html = await read("guest");
    expect(html).toContain(NO_ACCESS);
    expect(leaksIn(html)).toEqual([]);
    expect((await call("guest", "GET", `/boards/${board.id}/svg`)).status).toBe(
      404,
    );
    // The share gives nothing, the friend sees the board without it.
    expect(await read("friend")).toContain(NAME);
  });
});

describe("a board that goes away", () => {
  it("is gone from the page while it lies in the trash, and says so when it is deleted for good", async () => {
    const gone = await newBoard("Vergeht", `/projects/${team.project}`);
    const own = await ok(create("Bleibt", embed(gone.id)), 201);
    await followed(own.id);
    const shown = async (who: Name = "member") =>
      (await contentOf(own.id, who, "html")).text;
    expect(await shown("colleague")).toContain("Vergeht");
    const deleted = await ok(
      call("member", "DELETE", `/boards/${gone.id}`, undefined, {
        "If-Match": `"${gone.version}"`,
      }),
    );
    for (const who of ["member", "colleague"] as const) {
      const html = await shown(who);
      expect(html).toContain(NO_ACCESS);
      expect(html).not.toMatch(/Vergeht|\/svg/);
      expect(html).not.toContain(gone.id);
    }
    expect((await archiveOf(own.id, "member")).html).not.toMatch(
      /Vergeht|<img/,
    );
    await ok(
      call("member", "POST", `/boards/${gone.id}/restore`, {
        version: deleted.version,
      }),
    );
    expect(await shown("colleague")).toContain("Vergeht");

    sql(`DELETE FROM app.board WHERE id = '${gone.id}'`);
    expect(await shown()).toContain("Board: Gelöscht");
  });
});

describe("an editor from before there were boards", () => {
  it("is not let in, and the page says that it has the newer format", async () => {
    const secret = compose([
      "exec",
      "-T",
      "app",
      "printenv",
      "BETTER_AUTH_SECRET",
    ]).trim();
    const signature = createHmac("sha256", secret)
      .update(session)
      .digest("base64");
    const headers = {
      Origin: new URL(baseUrl).origin,
      Cookie: `qatlas-one.session_token=${encodeURIComponent(`${session}.${signature}`)}`,
    };
    const before = await contentOf(page.id, "member");
    const old = openClient(
      baseUrl,
      page.id,
      headers,
      String(FORMAT_VERSION - 1),
    );
    const current = openClient(baseUrl, page.id, headers);
    try {
      const closed = await waitFor(
        async () => old.closed,
        ({ length }) => length > 0,
        30_000,
        50,
      );
      expect(closed[0]).toEqual(COLLAB_CLOSE.format);
      expect(old.provider.isSynced).toBe(false);
      expect(
        await waitFor(async () => current.isSaved(), Boolean, 30_000, 50),
      ).toBe(true);
    } finally {
      old.destroy();
      current.destroy();
    }
    expect(await contentOf(page.id, "member")).toEqual(before);

    // An older server reads this and leaves the page alone, also one that had an older checkpoint.
    const own = await ok(create("Älter", "Text"), 201);
    const formats = () =>
      sql(
        `SELECT s.format FROM app.page_state s JOIN app.page_head h ON h.page_id = s.page_id AND h.state_revision = s.revision WHERE s.page_id = '${own.id}'`,
      );
    sql(`UPDATE app.page_state SET format = 1 WHERE page_id = '${own.id}'`);
    const { revision } = await contentOf(own.id, "member");
    await ok(put(own.id, "member", revision, embed(board.id)));
    expect(formats()).toBe(String(FORMAT_VERSION));
  });
});
