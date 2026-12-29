import { randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  boardPath,
  pagePath,
  projectPath,
  taskPath,
  teamspacePath,
} from "@/lib/auth/routes";
import { createApiTokenValue } from "@/lib/tokens/token";
import {
  acting,
  admin,
  call,
  ids,
  newPage,
  ok,
  role,
  setRole,
  setUp,
  sql,
  status,
  tearDown,
  team,
  ws,
  type Doc,
  type Name,
} from "./persoenlicher-bereich-daten";
import { baseUrl, waitFor } from "./stack";

// Boards in the search, in its trash and at both ends of links. The member and the colleague edit in
// the places of the team, the admin only reads there, the owner reaches them without being in them.
// Whoever does not see a board learns nothing of it on any of these ways.

type Who = Name | { token: string };
type Hit = {
  kind: string;
  id: string;
  title: string;
  place: { id: string } | null;
  excerpt: { text: string } | null;
  deletion: { version: number } | null;
};
type Link = {
  direction: string;
  origin: string;
  kind: string;
  id: string;
  title: string;
};
type Links = { data: Link[]; hidden: number };

const project = `/projects/${team.project}`;
const teamspace = `/teamspaces/${team.teamspace}`;
const inTeamspace = { kind: "teamspace", id: team.teamspace } as const;
let area = ""; // of the member, the friend may only read there
/** A word that nothing else contains. */
const word = (what: string) => `${what}${randomBytes(4).toString("hex")}`;
const at = (path: string) => new URL(baseUrl).origin + path;

const create = (name: string, place = project, who: Name = "member") =>
  ok(call(who, "POST", `${place}/boards`, { name }), 201);
const draw = (board: Doc, drawing: object, who: Name = "member") =>
  ok<{ added: string[] }>(
    call(who, "POST", `/boards/${board.id}/elements`, drawing),
  );
const read = (board: Doc) => ok(call("member", "GET", `/boards/${board.id}`));
const remove = async (board: Doc) =>
  ok(
    call("member", "DELETE", `/boards/${board.id}`, undefined, {
      "If-Match": `"${(await read(board)).version}"`,
    }),
  );
const restore = (board: Doc, target: object = {}) =>
  ok(
    call("member", "POST", `/boards/${board.id}/restore`, {
      version: board.version,
      ...target,
    }),
  );

/** Until the worker has followed the content of the objects. */
async function followed(kind: "board" | "page", ...objects: { id: string }[]) {
  const list = objects.map(({ id }) => `'${id}'`).join(",");
  sql(
    `UPDATE app.job SET run_at = 'epoch' WHERE status = 'queued' AND type = '${kind}_content' AND key IN (${list})`,
  );
  const open = await waitFor(
    async () =>
      sql(`SELECT count(*) FROM app.${kind}_head h WHERE h.${kind}_id IN (${list})
        AND NOT EXISTS (SELECT 1 FROM app.${kind}_content c WHERE c.${kind}_id = h.${kind}_id AND c.revision >= h.revision)`),
    (count) => count === "0",
    60_000,
    200,
  );
  expect(open).toBe("0");
}

const search = async (q: string, who: Who = "member", more = "") =>
  (
    await ok<{ data: Hit[] }>(
      call(
        who,
        "GET",
        `/search?q=${encodeURIComponent(q)}&fields=kind,id,title,place,excerpt,deletion${more}`,
      ),
    )
  ).data;
const idsOf = async (...input: Parameters<typeof search>) =>
  (await search(...input)).map(({ id }) => id);
const inTrash = (q: string, who?: Who) => idsOf(q, who, "&state=deleted");

const links = (path: string, who: Who = "member") =>
  ok<Links>(call(who, "GET", `${path}/links?limit=100`));
const briefs = async (path: string, who?: Who) =>
  (await links(path, who)).data
    .map(({ direction, origin, kind, id }) =>
      [direction, origin, kind, id].join(" "),
    )
    .sort();
const link = (from: string, kind: string, id: string, who: Name = "member") =>
  call(who, "PUT", `${from}/links/${kind}/${id}`);
const unlink = (from: string, kind: string, id: string, who: Name = "member") =>
  call(who, "DELETE", `${from}/links/${kind}/${id}`);
const page = (title: string, content = "", place = teamspace) =>
  ok(call("member", "POST", `${place}/pages`, newPage(title, content)), 201);
const task = (title: string, description = "") =>
  ok(call("member", "POST", `${project}/tasks`, { title, description }), 201);
/** A teamspace that only the member is in; the owner of the workspace reaches it. */
function hiddenPlace(): string {
  const id = randomUUID();
  admin(`INSERT INTO app.teamspace (id, workspace_id, name) VALUES ('${id}', '${ws.own}', 'Verborgen');
INSERT INTO app.place_member (place_id, workspace_id, kind, user_id, role_id)
  VALUES ('${id}', '${ws.own}', 'teamspace', '${ids.member}', ${role("project_manager")});`);
  return id;
}
/** A token of the member for a single place. */
function tokenFor(place: string): { token: string } {
  const value = createApiTokenValue();
  admin(`INSERT INTO app.api_token (user_id, name, token_hash, prefix, workspace_ids, project_ids)
    VALUES ('${ids.member}', 'eng', '${value.hash}', '${value.displayPrefix}', '{}', ARRAY['${place}']::uuid[]);`);
  return { token: value.token };
}

beforeAll(async () => {
  setUp();
  ({ id: area } = await ok(
    call("member", "PUT", `/workspaces/${ws.own}/personal-area`),
  ));
  admin(`INSERT INTO app.place_member (place_id, workspace_id, kind, user_id, role_id)
    VALUES ('${area}', '${ws.own}', 'personal', '${ids.friend}', ${role("project_viewer")});
INSERT INTO app.page_share (id, page_id, place_id, workspace_id, user_id, role_id, subpages)
    VALUES ('${randomUUID()}', '${team.page}', '${team.teamspace}', '${ws.own}', '${ids.guest}', ${role("project_editor")}, true);`);
});
afterAll(tearDown);

describe("the search", () => {
  it("finds a board by its name, its texts and the names of its frames", async () => {
    const [name, text, label, frame] = [
      word("brett"),
      word("notiz"),
      word("kasten"),
      word("rahmen"),
    ];
    const board = await create(`Skizze ${name}`);
    expect(await search(name)).toMatchObject([
      {
        kind: "board",
        id: board.id,
        title: `Skizze ${name}`,
        place: { id: team.project },
      },
    ]);
    const { added } = await draw(board, {
      add: [
        { type: "text", text: `Zuerst ${text}` },
        { type: "rectangle", text: label },
        { type: "frame", name: frame },
      ],
    });
    await followed("board", board);
    for (const q of [text, label, frame]) {
      const [hit, ...others] = await search(q);
      expect(others).toEqual([]);
      expect(hit).toMatchObject({ kind: "board", id: board.id });
      expect(hit!.excerpt!.text).toContain(q);
    }
    expect(await idsOf(text, "member", "&kind=page")).toEqual([]);

    const other = word("anders");
    await draw(board, { change: [{ id: added[0], text: other }] });
    await followed("board", board);
    expect(await idsOf(text)).toEqual([]);
    expect(await idsOf(other)).toEqual([board.id]);
    await draw(board, { remove: [added[0]] });
    await followed("board", board);
    expect(await idsOf(other)).toEqual([]);
    expect(await idsOf(label)).toEqual([board.id]);
  });

  it("tells of a board only who sees its place", async () => {
    const q = word("geschuetzt");
    const board = await create(`${q} im Projekt`);
    const mine = await create(`${q} privat`, `/personal-areas/${area}`);
    for (const it of [board, mine]) {
      await draw(it, { add: [{ type: "text", text: `Text ${q}` }] });
    }
    await followed("board", board, mine);
    expect((await idsOf(q)).sort()).toEqual([board.id, mine.id].sort());
    for (const who of ["colleague", "admin", "owner"] as const) {
      expect(await idsOf(q, who), who).toEqual([board.id]);
    }
    expect(await idsOf(q, "friend")).toEqual([mine.id]);
    // The guest has a share of a page beside it.
    for (const who of ["guest", "outsider", "instance"] as const) {
      expect(await idsOf(q, who), who).toEqual([]);
    }
    expect(await idsOf(q, tokenFor(team.project))).toEqual([board.id]);
    expect(await idsOf(q, tokenFor(team.teamspace))).toEqual([]);
  });

  it("follows a board to another place", async () => {
    const q = word("umzug");
    const board = await create("Zieht um");
    await draw(board, { add: [{ type: "text", text: q }] });
    await followed("board", board);
    expect(await idsOf(q, "colleague")).toEqual([board.id]);
    setRole("member", "project_manager", team.project);
    await ok(
      call("member", "PUT", `/boards/${board.id}/place`, {
        version: (await read(board)).version,
        personalId: area,
      }),
    );
    expect(await idsOf(q, "colleague")).toEqual([]);
    expect(await search(q)).toMatchObject([{ place: { id: area } }]);
  });

  it("finds a deleted board in the trash alone, and by its version it comes back", async () => {
    const q = word("papierkorb");
    const board = await create("Wird gelöscht");
    await draw(board, { add: [{ type: "text", text: q }] });
    await followed("board", board);
    await remove(board);
    expect(await idsOf(q)).toEqual([]);
    const [hit] = await search(q, "member", "&state=deleted");
    expect(hit).toMatchObject({ kind: "board", id: board.id });
    expect(await inTrash(q, "colleague")).toEqual([board.id]);
    // Reading the place is not enough for its trash.
    for (const who of [
      "admin",
      "friend",
      "guest",
      "outsider",
      "instance",
    ] as const) {
      expect(await inTrash(q, who), who).toEqual([]);
    }
    expect(await inTrash(q, tokenFor(team.teamspace))).toEqual([]);

    await restore({ ...board, version: hit!.deletion!.version });
    expect(await idsOf(q)).toEqual([board.id]);
    expect(await inTrash(q)).toEqual([]);
  });

  it("finds what was written just before the deletion, once the board is back", async () => {
    const q = word("zuletzt");
    const board = await create("Schnell weg");
    await draw(board, { add: [{ type: "text", text: q }] });
    const deleted = await remove(board);
    const waiting = `SELECT count(*) FROM app.job WHERE type = 'board_content' AND key = '${board.id}' AND status IN ('queued', 'running')`;
    sql(
      `UPDATE app.job SET run_at = 'epoch' WHERE status = 'queued' AND type = 'board_content' AND key = '${board.id}'`,
    );
    expect(
      await waitFor(
        async () => sql(waiting),
        (count) => count === "0",
        60_000,
        200,
      ),
    ).toBe("0");
    await restore(deleted);
    await followed("board", board);
    expect(await idsOf(q)).toEqual([board.id]);
  });

  it("loses the boards of a deleted place until it is back", async () => {
    const q = word("ort");
    const place = hiddenPlace();
    const board = await create(q, `/teamspaces/${place}`);
    expect(await idsOf(q)).toEqual([board.id]);
    sql(
      `INSERT INTO app.trashed_place (place_id, workspace_id, kind, deleted_by) VALUES ('${place}', '${ws.own}', 'teamspace', '${ids.member}')`,
    );
    for (const who of ["member", "owner", "colleague"] as const) {
      expect(await idsOf(q, who), who).toEqual([]);
      expect(await inTrash(q, who), who).toEqual([]);
    }
    sql(`DELETE FROM app.trashed_place WHERE place_id = '${place}'`);
    expect(await idsOf(q)).toEqual([board.id]);
  });
});

describe("the links of the elements", () => {
  it("lead to every object of the workspace once and are seen at both ends", async () => {
    const plan = await page("Plan");
    const work = await task("Arbeit");
    const other = await create("Anderes Brett");
    const board = await create("Übersicht");
    const to = (path: string) => ({ type: "rectangle", link: at(path) });
    const { added } = await draw(board, {
      add: [
        to(pagePath(ws.own, inTeamspace, plan.id)),
        to(pagePath(ws.own, inTeamspace, plan.id)),
        to(taskPath(ws.own, team.project, work.id)),
        to(projectPath(ws.own, team.project)),
        to(teamspacePath(ws.own, team.teamspace)),
        to(boardPath(ws.own, { kind: "project", id: team.project }, other.id)),
        // Itself, nothing that exists, and somebody else's instance.
        to(boardPath(ws.own, { kind: "project", id: team.project }, board.id)),
        to(pagePath(ws.own, inTeamspace, randomUUID())),
        {
          type: "text",
          text: "x",
          link: `https://example.org${taskPath(ws.own, team.project, work.id)}`,
        },
      ],
    });
    await followed("board", board);
    expect(await briefs(`/boards/${board.id}`)).toEqual(
      [
        `outgoing text page ${plan.id}`,
        `outgoing text task ${work.id}`,
        `outgoing text project ${team.project}`,
        `outgoing text teamspace ${team.teamspace}`,
        `outgoing text board ${other.id}`,
      ].sort(),
    );
    const incoming = `incoming text board ${board.id}`;
    const ends = [
      `/pages/${plan.id}`,
      `/tasks/${work.id}`,
      project,
      teamspace,
      `/boards/${other.id}`,
    ];
    for (const end of ends) {
      expect(await briefs(end), end).toContain(incoming);
      // Whoever only reads the places sees them as well.
      expect(await briefs(end, "admin"), end).toContain(incoming);
    }
    expect((await links(`/pages/${plan.id}`)).data).toMatchObject([
      { title: "Übersicht" },
    ]);

    const start = (
      await ok<{ nextCursor: string }>(
        call("colleague", "GET", `/workspaces/${ws.own}/changes`),
      )
    ).nextCursor;
    await draw(board, { remove: added.slice(0, 2) });
    await followed("board", board);
    expect(await briefs(`/pages/${plan.id}`)).toEqual([]);
    const { data } = await ok<{ data: { id: string }[] }>(
      call(
        "colleague",
        "GET",
        `/workspaces/${ws.own}/changes?limit=100&after=${encodeURIComponent(start)}`,
      ),
    );
    expect(data.map(({ id }) => id)).toEqual(
      expect.arrayContaining([plan.id, board.id]),
    );

    // In the trash they are gone at the other end, and back with the board.
    const deleted = await remove(board);
    expect(await links(`/tasks/${work.id}`)).toMatchObject({
      data: [],
      hidden: 0,
    });
    await restore(deleted);
    expect(await briefs(`/tasks/${work.id}`)).toEqual([incoming]);
  });

  it("come from the text of a page and from the description of a task as well", async () => {
    const board = await create("Genannt");
    const address = at(
      boardPath(ws.own, { kind: "project", id: team.project }, board.id),
    );
    const naming = await page(
      "Nennt es",
      `Siehe [Brett](${address}).\n\n::bookmark[x]{href="${address}"}`,
    );
    const work = await task("Nennt es auch", `Siehe ${address}`);
    await followed("page", naming);
    expect(await briefs(`/boards/${board.id}`)).toEqual([
      `incoming description task ${work.id}`,
      `incoming text page ${naming.id}`,
    ]);
    expect(await briefs(`/pages/${naming.id}`)).toEqual([
      `outgoing text board ${board.id}`,
    ]);
    expect(await briefs(`/tasks/${work.id}`)).toEqual([
      `outgoing description board ${board.id}`,
    ]);
    const deleted = await remove(board);
    expect(await briefs(`/pages/${naming.id}`)).toEqual([]);
    expect(await briefs(`/tasks/${work.id}`)).toEqual([]);
    await restore(deleted);
    expect(await briefs(`/tasks/${work.id}`)).toHaveLength(1);
  });

  it("are a mere number for who does not see the board, and none from a personal area", async () => {
    const plan = await page("Ziel");
    const target = {
      type: "rectangle",
      link: at(pagePath(ws.own, inTeamspace, plan.id)),
    };
    const secret = await create("Verborgen", `/teamspaces/${hiddenPlace()}`);
    const mine = await create("Privat", `/personal-areas/${area}`);
    for (const board of [secret, mine]) await draw(board, { add: [target] });
    await followed("board", secret, mine);
    const path = `/pages/${plan.id}`;
    expect(await briefs(path)).toEqual(
      [secret, mine].map(({ id }) => `incoming text board ${id}`).sort(),
    );
    for (const who of ["colleague", "admin"] as const) {
      expect(await links(path, who), who).toMatchObject({
        data: [],
        hidden: 1,
      });
    }
    expect(await briefs(path, "owner")).toEqual([
      `incoming text board ${secret.id}`,
    ]);
    expect(await links(path, "owner")).toMatchObject({ hidden: 0 });
    for (const who of ["friend", "guest", "outsider", "instance"] as const) {
      for (const it of [path, `/boards/${secret.id}`]) {
        expect(await status(call(who, "GET", `${it}/links`)), who).toBe(404);
      }
    }
    // The friend sees the board in the area, but not where it leads.
    expect(await links(`/boards/${mine.id}`, "friend")).toMatchObject({
      data: [],
      hidden: 1,
    });
    const single = tokenFor(team.teamspace);
    expect(await links(path, single)).toMatchObject({ data: [], hidden: 1 });
    expect(
      acting(
        "colleague",
        `SELECT 'seen ' || count(*) FROM app.board_reference WHERE board_id IN ('${secret.id}', '${mine.id}');
SELECT 'read ' || count(*) FROM app.board_content WHERE board_id IN ('${secret.id}', '${mine.id}');`,
      ),
    ).toMatch(/seen 0\nread 0/);
  });

  it("tell nobody whether an address that its author does not see exists", async () => {
    const hidden = hiddenPlace();
    const secret = await page("Geheim", "", `/teamspaces/${hidden}`);
    const board = await create("Ratespiel");
    const guess = (id: string) => ({
      type: "rectangle",
      link: at(pagePath(ws.own, { kind: "teamspace", id: hidden }, id)),
    });
    await draw(
      board,
      { add: [guess(secret.id), guess(randomUUID())] },
      "colleague",
    );
    await followed("board", board);
    expect(await links(`/boards/${board.id}`, "colleague")).toMatchObject({
      data: [],
      hidden: 0,
    });
    expect(await briefs(`/pages/${secret.id}`)).toEqual([]);
  });
});

describe("links by hand", () => {
  it("join a board with a page, a task and another board", async () => {
    const board = await create("Mitte");
    const other = await create("Rand", teamspace);
    const plan = await page("Seite");
    const work = await task("Aufgabe");
    const path = `/boards/${board.id}`;
    expect(await ok(link(path, "page", plan.id))).toEqual({
      direction: "outgoing",
      origin: "manual",
      kind: "page",
      id: plan.id,
      title: "Seite",
      shortId: null,
    });
    expect(
      await ok(link(`/tasks/${work.id}`, "board", board.id)),
    ).toMatchObject({ direction: "outgoing", kind: "board", title: "Mitte" });
    await ok(link(path, "board", other.id));
    // Once per pair, whichever end it was made at.
    expect(
      await ok(link(`/pages/${plan.id}`, "board", board.id)),
    ).toMatchObject({ direction: "incoming", id: board.id });
    expect(await briefs(path)).toEqual(
      [
        `outgoing manual page ${plan.id}`,
        `incoming manual task ${work.id}`,
        `outgoing manual board ${other.id}`,
      ].sort(),
    );
    expect(await briefs(`/boards/${other.id}`)).toEqual([
      `incoming manual board ${board.id}`,
    ]);

    expect(await status(unlink(`/pages/${plan.id}`, "board", board.id))).toBe(
      204,
    );
    expect(await status(unlink(path, "page", plan.id))).toBe(404);
    expect(await briefs(`/pages/${plan.id}`)).toEqual([]);

    const deleted = await remove(board);
    expect(await links(`/tasks/${work.id}`)).toMatchObject({
      data: [],
      hidden: 0,
    });
    await restore(deleted);
    expect(await briefs(`/tasks/${work.id}`)).toEqual([
      `incoming manual board ${board.id}`.replace("incoming", "outgoing"),
    ]);
    sql(`DELETE FROM app.board WHERE id = '${board.id}'`);
    expect(
      sql(
        `SELECT count(*) FROM app.object_link WHERE '${board.id}' IN (source_board_id::text, target_board_id::text)`,
      ),
    ).toBe("0");
  });

  it("need the right to edit at one end and sight of the other", async () => {
    const board = await create("Hier");
    const path = `/boards/${board.id}`;
    const secret = await create("Dort", `/teamspaces/${hiddenPlace()}`);
    expect(await status(link(path, "page", team.page, "admin"))).toBe(403);
    expect(await status(link(path, "board", board.id))).toBe(400);
    expect(await status(link(path, "project", team.project))).toBe(400);
    for (const who of ["friend", "guest", "outsider", "instance"] as const) {
      expect(await status(link(path, "page", team.page, who)), who).toBe(404);
      expect(
        await status(link(`/pages/${team.page}`, "board", board.id, who)),
        who,
      ).toBe(404);
    }
    const answers = await Promise.all(
      [secret.id, randomUUID()].map(async (id) => {
        const answer = await link(path, "board", id, "colleague");
        return [answer.status, (await answer.json()).error.message];
      }),
    );
    expect(answers[0]![0]).toBe(404);
    expect(answers[0]).toEqual(answers[1]);

    // Two boards of different workspaces are never joined.
    const foreign = randomUUID();
    admin(`INSERT INTO app.teamspace (id, workspace_id, name) VALUES ('${foreign}', '${ws.other}', 'Fremd');
INSERT INTO app.workspace_member (workspace_id, user_id, role_id) VALUES ('${ws.other}', '${ids.member}', ${role("member")});
INSERT INTO app.place_member (place_id, workspace_id, kind, user_id, role_id)
  VALUES ('${foreign}', '${ws.other}', 'teamspace', '${ids.member}', ${role("project_manager")});`);
    const there = await create("Fremd", `/teamspaces/${foreign}`);
    expect(await status(link(path, "board", there.id))).toBe(400);
    await draw(board, {
      add: [
        {
          type: "rectangle",
          link: at(
            boardPath(ws.other, { kind: "teamspace", id: foreign }, there.id),
          ),
        },
      ],
    });
    await followed("board", board);
    expect(await links(path)).toMatchObject({ data: [], hidden: 0 });

    await ok(link(path, "board", secret.id));
    expect(await links(path, "colleague")).toMatchObject({
      data: [],
      hidden: 1,
    });
  });
});
