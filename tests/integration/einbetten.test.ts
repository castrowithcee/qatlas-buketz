import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type * as Y from "yjs";
import { openClient, type TestClient } from "@/collab/test-client";
import {
  checkEmbedding,
  EMBEDDABLE,
  embedInPage,
  takeFromPage,
  type EmbedObject,
  type ShownObject,
} from "@/lib/pages";
import { createTypes, FRAGMENT } from "@/lib/pages/collab/state";
import { findPagesToEdit } from "@/lib/pages/embed-targets";
import { publish } from "@/lib/shares";
import setupConverter from "../build-page-converter";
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
  ws,
  type Doc,
  type Name,
} from "./persoenlicher-bereich-daten";
import { baseUrl, compose, filesScanned, waitFor } from "./stack";

// Showing a board, a base or a file at the end of a page from outside of its editor: who may, what the page gets,
// how it is taken back, and what is said of others who do not see it. The page lies in the teamspace of the
// team. One board lies there too, another one where only the member is, and one in the member's own area.
vi.mock("@/lib/db", async () => import("./psql-db"));

const run = randomBytes(4).toString("hex");
const SECRET = `Geheim${run}`;
const hiddenPlace = randomUUID();
const abroad = { teamspace: randomUUID(), page: randomUUID() };
let area = "";
const boards = {} as Record<"team" | "hidden" | "own", ShownObject>;
const bases = {} as Record<"team" | "hidden", ShownObject>;
const files = {} as Record<"team" | "hidden", ShownObject>;

const board = (id: string): ShownObject => ({ kind: "board", id });
const base = (id: string): ShownObject => ({ kind: "base", id });
const file = (id: string): ShownObject => ({ kind: "file", id });
const create = async (content = "Davor") =>
  (
    await ok(
      call(
        "member",
        "POST",
        `/teamspaces/${team.teamspace}/pages`,
        newPage(`Seite ${run}`, content),
      ),
      201,
    )
  ).id;
async function contentOf(id: string, who: Name = "member") {
  const response = await call(who, "GET", `/pages/${id}/content`);
  const text = await response.text();
  expect(response.status, text).toBe(200);
  return { text, revision: response.headers.get("etag")! };
}
const write = async (
  id: string,
  who: Name,
  change: (text: string) => string,
) => {
  const { text, revision } = await contentOf(id, who);
  await ok(
    call(who, "PUT", `/pages/${id}/content`, change(text), {
      "Content-Type": "text/markdown",
      "If-Match": revision,
    }),
  );
};
/** The page as the colleague has it open to write. */
function openEditor(page: string) {
  const session = randomBytes(24).toString("hex");
  admin(`INSERT INTO app.auth_session (id, expires_at, token, updated_at, user_id)
  VALUES ('${randomUUID()}', now() + interval '1 hour', '${session}', now(), '${ids.colleague}');`);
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
  const client = openClient(baseUrl, page, {
    Origin: new URL(baseUrl).origin,
    Cookie: `buketz.session_token=${encodeURIComponent(`${session}.${signature}`)}`,
  });
  const until = (is: (client: TestClient) => boolean) =>
    waitFor(async () => is(client), Boolean, 30_000, 50).then((done) =>
      expect(done).toBe(true),
    );
  return { client, until };
}
async function embed(page: string, object: ShownObject, who: Name = "member") {
  const result = await embedInPage(actor(who), page, object);
  if (result.status !== "embedded") throw new Error(result.status);
  return result;
}
/** Null for who may not embed it. */
async function reach(page: string, object: EmbedObject, who: Name = "member") {
  const ready = await checkEmbedding(actor(who), page, object);
  return ready.status === "ready" ? ready.reach : null;
}

beforeAll(async () => {
  setupConverter();
  setUp();
  admin(`INSERT INTO app.teamspace (id, workspace_id, name) VALUES ('${hiddenPlace}', '${ws.own}', '${SECRET}');
INSERT INTO app.place_member (place_id, workspace_id, kind, user_id, role_id) VALUES
  ('${hiddenPlace}', '${ws.own}', 'teamspace', '${ids.member}', ${role("project_editor")});
INSERT INTO app.workspace_member (workspace_id, user_id, role_id) VALUES ('${ws.other}', '${ids.member}', ${role("member")});
INSERT INTO app.teamspace (id, workspace_id, name) VALUES ('${abroad.teamspace}', '${ws.other}', 'Fremd');
INSERT INTO app.place_member (place_id, workspace_id, kind, user_id, role_id) VALUES
  ('${abroad.teamspace}', '${ws.other}', 'teamspace', '${ids.member}', ${role("project_editor")});`);
  admin(`WITH added AS (
  INSERT INTO app.page (id, workspace_id, place_id, position, title, type_id)
    SELECT '${abroad.page}', '${ws.other}', '${abroad.teamspace}', 1, 'Fremde Seite', t.id
      FROM app.page_type t WHERE t.workspace_id = '${ws.other}' AND t.active LIMIT 1
  RETURNING id, workspace_id, title, type_id)
INSERT INTO app.page_version (page_id, workspace_id, number, title, type_id, content)
  SELECT id, workspace_id, 1, title, type_id, '' FROM added;`);
  area = (
    await ok(call("member", "PUT", `/workspaces/${ws.own}/personal-area`))
  ).id;
  const newBoard = async (place: string, name: string) =>
    board(
      (await ok<Doc>(call("member", "POST", `/${place}/boards`, { name }), 201))
        .id,
    );
  boards.team = await newBoard(`teamspaces/${team.teamspace}`, "Offen");
  boards.hidden = await newBoard(`teamspaces/${hiddenPlace}`, `${SECRET}board`);
  boards.own = await newBoard(`personal-areas/${area}`, `${SECRET}eigen`);
  const upload = async (place: string, name: string) =>
    file(
      (
        await ok<Doc>(
          call(
            "member",
            "POST",
            `/teamspaces/${place}/files?name=${name}`,
            "x",
          ),
          201,
        )
      ).id,
    );
  bases.team = base(team.base);
  bases.hidden = base(randomUUID());
  admin(`INSERT INTO app.base (id, workspace_id, name) VALUES ('${bases.hidden.id}', '${ws.own}', '${SECRET}base');
INSERT INTO app.place_member (place_id, workspace_id, kind, user_id, role_id) VALUES
  ('${bases.hidden.id}', '${ws.own}', 'base', '${ids.member}', ${role("project_editor")});`);
  files.team = await upload(team.teamspace, "plan.txt");
  files.hidden = await upload(hiddenPlace, `${SECRET}.txt`);
  await filesScanned(ws.own);
});
afterAll(tearDown);

describe("putting something at the end of a page", () => {
  it("gives the page the block of its editor and copies nothing", async () => {
    const page = await create();
    const counts = () =>
      sql(
        `SELECT (SELECT count(*) FROM app.file WHERE workspace_id = '${ws.own}') || ' ' || (SELECT count(*) FROM app.board WHERE workspace_id = '${ws.own}')`,
      );
    const before = counts();
    const first = await embed(page, boards.team);
    expect(first).toMatchObject({ name: "Offen", page: `Seite ${run}` });
    await embed(page, files.team);
    expect((await contentOf(page)).text.trim()).toMatch(
      new RegExp(
        `^Davor\\n\\n::board\\[Offen\\]\\{#${first.blocks[0]} board="${boards.team.id}"\\}\\n\\n::file\\[plan\\.txt\\]\\{#\\w+ file="${files.team.id}"\\}\\n\\n::blank`,
      ),
    );
    expect(counts()).toBe(before);
    // Everybody who sees the page sees that there is something, and not what.
    await embed(page, boards.hidden);
    const shown = await embed(page, bases.team);
    await embed(page, bases.hidden);
    const { text } = await contentOf(page, "colleague");
    expect(text).toContain(
      `::base[Lager]{#${shown.blocks[0]} base="${team.base}"}`,
    );
    expect(text).toContain("Keine Berechtigung");
    expect(text).not.toContain(SECRET);
  });

  it("reaches an open editor at once, and leaves what is written there", async () => {
    const page = await create();
    const { client, until } = openEditor(page);
    const names = ({ provider }: TestClient) =>
      provider.document
        .getXmlFragment(FRAGMENT)
        .toArray()
        .map((block) => (block as Y.XmlElement).nodeName);
    try {
      await until((it) => it.isSaved());
      const { blocks } = await embed(page, boards.team);
      await until((it) => names(it).includes("board"));
      client.text.insert(0, "Weiter und ");
      await until((it) => it.isSaved());
      expect(
        await takeFromPage(actor("member"), page, boards.team, blocks),
      ).toEqual({ status: "taken" });
      await until((it) => !names(it).includes("board"));
      expect((await contentOf(page)).text.trim()).toBe("Weiter und Davor");
    } finally {
      client.destroy();
    }
  });

  it("is only for who may edit the page, which others do not learn of", async () => {
    const page = await create();
    const before = await contentOf(page);
    for (const who of ["friend", "guest", "outsider", "instance"] as const) {
      for (const id of [page, randomUUID()]) {
        expect(await embedInPage(actor(who), id, boards.team), who).toEqual({
          status: "page_not_found",
        });
      }
    }
    expect(await embedInPage(actor("admin"), page, boards.team)).toEqual({
      status: "forbidden",
    });
    expect(await embedInPage(actor("member"), "x", boards.team)).toEqual({
      status: "page_not_found",
    });
    expect(await contentOf(page)).toEqual(before);
  });

  it("is refused for what the account does not see like for what does not exist", async () => {
    const page = await create();
    const before = await contentOf(page);
    for (const object of [
      boards.hidden,
      boards.own,
      board(randomUUID()),
      bases.hidden,
      base(randomUUID()),
      base(boards.team.id),
      files.hidden,
      file(randomUUID()),
      // The ID of another kind.
      file(boards.team.id),
      board("x"),
    ]) {
      expect(await embedInPage(actor("colleague"), page, object)).toEqual({
        status: "not_found",
      });
    }
    expect(await contentOf(page)).toEqual(before);
  });

  it("stays within the workspace", async () => {
    expect(
      await embedInPage(actor("member"), abroad.page, boards.team),
    ).toEqual({ status: "other_workspace" });
  });
});

describe("taking it back", () => {
  it("takes the block alone, whatever others have done since", async () => {
    const page = await create();
    const { blocks } = await embed(page, boards.hidden);
    // Who does not see the board moves it to the top and writes around it.
    await write(page, "colleague", (text) => {
      const line = text.split("\n").find((it) => it.startsWith("::board"))!;
      return `${line}\n\n${text.replace(line, "Dazwischen").replace(/::blank.*/, "Danach")}`;
    });
    expect(
      await takeFromPage(actor("member"), page, boards.hidden, blocks),
    ).toEqual({ status: "taken" });
    const { text } = await contentOf(page);
    expect(text).not.toContain("::board");
    expect(text).toMatch(/Davor[\s\S]*Dazwischen[\s\S]*Danach/);
    const after = await contentOf(page);
    expect(
      await takeFromPage(actor("member"), page, boards.hidden, blocks),
    ).toEqual({ status: "gone" });
    expect(await contentOf(page)).toEqual(after);
  });

  it("never takes anything else, and is only for who may edit the page", async () => {
    const page = await create();
    const { blocks } = await embed(page, boards.team);
    const before = await contentOf(page);
    const other = /\{#(\w+)\}/.exec(before.text)?.[1] ?? "a00000000000";
    expect(
      await takeFromPage(actor("member"), page, boards.team, [other]),
    ).toEqual({ status: "gone" });
    expect(
      await takeFromPage(actor("member"), page, boards.hidden, blocks),
    ).toEqual({ status: "gone" });
    for (const [who, status] of [
      ["admin", "forbidden"],
      ["friend", "page_not_found"],
      ["guest", "page_not_found"],
      ["outsider", "page_not_found"],
    ] as const) {
      expect(
        await takeFromPage(actor(who), page, boards.team, blocks),
        who,
      ).toEqual({ status });
    }
    expect(await contentOf(page)).toEqual(before);
  });

  it("takes the line of a reference only while nothing else stands in it", async () => {
    const page = await create();
    const named = { kind: "page" as const, id: team.page };
    const line = "zeilezeile12";
    const take = () => takeFromPage(actor("member"), page, named, [line]);
    const { client, until } = openEditor(page);
    try {
      await until((it) => it.isSaved());
      const fragment = client.provider.document.getXmlFragment(FRAGMENT);
      const block = { ...EMBEDDABLE.page.block(named), attrs: { id: line } };
      fragment.push(createTypes([block]));
      const written = fragment.get(fragment.length - 1) as Y.XmlElement;
      written.insert(0, createTypes([{ type: "text", text: "Siehe " }]));
      await until((it) => it.isSaved());
      expect(await take()).toEqual({ status: "kept" });
      expect((await contentOf(page)).text).toContain("Siehe ");
      written.delete(0, 1);
      await until((it) => it.isSaved());
      expect(
        await takeFromPage(actor("outsider"), page, named, [line]),
      ).toEqual({ status: "page_not_found" });
      expect(await take()).toEqual({ status: "taken" });
      await until(() => fragment.length === 1);
      expect(await take()).toEqual({ status: "gone" });
      expect((await contentOf(page)).text.trim()).toBe("Davor");
    } finally {
      client.destroy();
    }
  });
});

describe("whether everybody who sees the page sees it too", () => {
  const share = (page: string, who: Name, subpages = false) =>
    admin(`INSERT INTO app.page_share (id, page_id, place_id, workspace_id, user_id, role_id, subpages) VALUES
  ('${randomUUID()}', '${page}', '${team.teamspace}', '${ws.own}', '${ids[who]}', ${role("project_viewer")}, ${subpages});`);

  it("follows the members of both places", async () => {
    const page = await create();
    expect(await reach(page, boards.team)).toBe("all");
    expect(await reach(page, boards.hidden)).toBe("some");
    expect(await reach(page, files.hidden)).toBe("some");
    expect(await reach(page, bases.team)).toBe("all");
    expect(await reach(page, bases.hidden)).toBe("some");
    expect((await embed(page, boards.hidden)).reach).toBe("some");
    // On a page that only the member and the owner of the workspace see.
    const own = await ok(
      call(
        "member",
        "POST",
        `/teamspaces/${hiddenPlace}/pages`,
        newPage("Innen"),
      ),
      201,
    );
    expect(await reach(own.id, boards.hidden)).toBe("all");
    expect(await reach(own.id, boards.team)).toBe("all");
  });

  it("follows shares of the page and of those above it, but a file of its place comes along", async () => {
    const page = await create();
    const below = (
      await ok(
        call("member", "POST", `/teamspaces/${team.teamspace}/pages`, {
          ...newPage("Darunter"),
          parentId: page,
        }),
        201,
      )
    ).id;
    share(page, "guest");
    expect(await reach(page, boards.team)).toBe("some");
    expect(await reach(page, files.team)).toBe("all");
    expect(await reach(below, boards.team)).toBe("all");
    share(page, "friend", true);
    expect(await reach(below, boards.team)).toBe("some");
    expect(await reach(below, files.team)).toBe("all");
  });

  it("follows a public link, only as long as it is open", async () => {
    const page = await create();
    const result = await publish(actor("owner"), { kind: "page", id: page });
    if (result.status !== "published") throw new Error(result.status);
    expect(await reach(page, boards.team)).toBe("some");
    expect(await reach(page, files.team)).toBe("all");
    const allow = (is: boolean) =>
      admin(
        `UPDATE app.workspace_setting SET public_shares = ${is} WHERE workspace_id = '${ws.own}';`,
      );
    allow(false);
    expect(await reach(page, boards.team)).toBe("all");
    allow(true);
  });

  it("says that something is personal as long as nobody else on the page sees it", async () => {
    const page = await create();
    expect(await reach(page, boards.own)).toBe("personal");
    admin(`INSERT INTO app.place_member (place_id, workspace_id, kind, user_id, role_id)
  VALUES ('${area}', '${ws.own}', 'personal', '${ids.colleague}', ${role("project_viewer")});`);
    expect(await reach(page, boards.own)).toBe("some");
    admin(
      `DELETE FROM app.place_member WHERE place_id = '${area}' AND user_id = '${ids.colleague}';`,
    );
    const own = await ok(
      call("member", "POST", `/personal-areas/${area}/pages`, newPage("Mein")),
      201,
    );
    expect(await reach(own.id, boards.own)).toBe("all");
  });

  it("is known of a page that is named, with its own shares", async () => {
    const page = await create();
    const inHidden = (
      await ok(
        call(
          "member",
          "POST",
          `/teamspaces/${hiddenPlace}/pages`,
          newPage(`${SECRET}seite`),
        ),
        201,
      )
    ).id;
    const named = (id: string): EmbedObject => ({ kind: "page", id });
    expect(await reach(page, named(inHidden))).toBe("some");
    expect(await reach(page, named(team.page))).toBe("all");
    const named2 = await create();
    share(page, "guest");
    expect(await reach(page, named(named2))).toBe("some");
    share(named2, "guest");
    expect(await reach(page, named(named2))).toBe("all");
    expect(
      await checkEmbedding(actor("colleague"), page, named(inHidden)),
    ).toEqual({ status: "not_found" });
    expect(
      await checkEmbedding(actor("colleague"), page, named(randomUUID())),
    ).toEqual({ status: "not_found" });
    expect(await reach(page, named(abroad.page))).toBeNull();
  });

  it("is told to nobody who may not embed it", async () => {
    const page = await create();
    expect(await reach(page, boards.hidden, "colleague")).toBeNull();
    for (const who of [
      "admin",
      "friend",
      "guest",
      "outsider",
      "instance",
    ] as const) {
      expect(await reach(page, boards.team, who), who).toBeNull();
      // The function itself, for a place whose ID somebody knows.
      for (const place of [team.teamspace, hiddenPlace, area]) {
        expect(
          acting(
            who,
            `SELECT app.embedding_reach('${page}', '${place}', false, NULL) IS NULL;`,
          ),
        ).toMatch(/^t$/m);
      }
    }
    for (const place of [hiddenPlace, area, randomUUID()]) {
      expect(
        acting(
          "colleague",
          `SELECT app.embedding_reach('${page}', '${place}', false, NULL) IS NULL;`,
        ),
      ).toMatch(/^t$/m);
    }
  });
});

it("offers the pages that the account may edit, and no other", async () => {
  const page = await create();
  const found = async (who: Name, text = "", workspace = ws.own) =>
    (await findPagesToEdit(actor(who), workspace, text)).map(({ id }) => id);
  const indexed = await waitFor(
    () => found("member", `Seite ${run}`),
    (hits) => hits.includes(page),
    60_000,
    200,
  );
  expect(indexed).toContain(page);
  expect(await found("member")).toContain(page);
  expect(await found("colleague")).toContain(page);
  // The admin only reads there. The others see none of them.
  for (const who of [
    "admin",
    "friend",
    "guest",
    "outsider",
    "instance",
  ] as const) {
    expect(await found(who), who).toEqual([]);
    expect(await found(who, `Seite ${run}`), who).toEqual([]);
  }
  expect(await found("member", "", ws.other)).not.toContain(page);
  // A page that is shared to be edited is no page of a place.
  admin(`INSERT INTO app.page_share (id, page_id, place_id, workspace_id, user_id, role_id) VALUES
  ('${randomUUID()}', '${page}', '${team.teamspace}', '${ws.own}', '${ids.guest}', ${role("project_editor")});`);
  expect(await found("guest")).toEqual([]);
  expect(await embedInPage(actor("guest"), page, boards.team)).toEqual({
    status: "page_not_found",
  });
});
