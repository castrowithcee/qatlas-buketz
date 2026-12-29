import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApiTokenValue } from "@/lib/tokens/token";
import {
  acting,
  admin,
  call,
  ids,
  ok,
  role,
  setRole,
  setUp,
  sql,
  tearDown,
  team,
  tokens,
  ws,
  type Doc,
  type Name,
} from "./persoenlicher-bereich-daten";
import { psql, psqlSession, waitFor } from "./stack";

// Boards at their place: who reads and changes them, moving, the trash and the changes. The member and
// the colleague edit in the project and the teamspace of the team, the admin reads there.

type Who = Name | { token: string };
type Item = Record<string, unknown> & { id: string; version: number };
type Place =
  { projectId: string } | { teamspaceId: string } | { personalId: string };

const project = { projectId: team.project };
const teamspace = { teamspaceId: team.teamspace };
let area: { personalId: string }; // of the member, the friend may only read there
let own: { projectId: string }; // a project in it

const pathOf = (place: Place) => {
  const [[key, id]] = Object.entries(place) as [[string, string]];
  return `/${{ projectId: "projects", teamspaceId: "teamspaces", personalId: "personal-areas" }[key]}/${id}`;
};
const status = async (response: Promise<Response>) => {
  const answer = await response;
  const body = await answer.json();
  return `${answer.status}${answer.ok ? "" : ` ${body.error.code}`}`;
};
const create = (place: Place, name: string, who: Who = "member") =>
  ok(call(who, "POST", `${pathOf(place)}/boards`, { name }), 201);
const read = (board: Doc, who: Who = "member") =>
  ok(call(who, "GET", `/boards/${board.id}`));
const rename = (board: Doc, name: string, who: Who = "member") =>
  call(who, "PATCH", `/boards/${board.id}`, { version: board.version, name });
const move = (board: Doc, target: Place, who: Who = "member") =>
  call(who, "PUT", `/boards/${board.id}/place`, {
    version: board.version,
    ...target,
  });
const remove = (board: Doc, who: Who = "member") =>
  call(who, "DELETE", `/boards/${board.id}`, undefined, {
    "If-Match": String(board.version),
  });
const restore = (board: Doc, target: object = {}, who: Who = "member") =>
  call(who, "POST", `/boards/${board.id}/restore`, {
    version: board.version,
    ...target,
  });
const preview = (
  what: "place" | "restore",
  board: Doc,
  target: Place,
  who: Who = "member",
) =>
  call(
    who,
    "GET",
    `/boards/${board.id}/${what}/preview?${new URLSearchParams(target)}`,
  );
type Listing = { data: Item[]; nextCursor: string | null };
const list = (path: string, who: Who = "member") =>
  ok<Listing>(call(who, "GET", path));
const idsIn = async (path: string, who?: Who) =>
  (await list(`${path}?limit=100`, who)).data.map(({ id }) => id);

const changes = `/workspaces/${ws.own}/changes`;
const cursorOf = async (who: Who) => (await list(changes, who)).nextCursor!;
const since = async (cursor: string, who: Who) =>
  (await list(`${changes}?limit=100&after=${encodeURIComponent(cursor)}`, who))
    .data;

/** A token of the member with a restriction. */
function newToken(columns: string, values: string): { token: string } {
  const value = createApiTokenValue();
  admin(`INSERT INTO app.api_token (user_id, name, token_hash, prefix, ${columns})
    VALUES ('${ids.member}', 'eng', '${value.hash}', '${value.displayPrefix}', ${values});`);
  return { token: value.token };
}
/** A place of the team that the member manages, for a test that changes the place itself. */
function newPlace(kind: "project" | "teamspace", name: string): string {
  const id = randomUUID();
  admin(`INSERT INTO app.${kind} (id, workspace_id, name) VALUES ('${id}', '${ws.own}', '${name}');
INSERT INTO app.place_member (place_id, workspace_id, kind, user_id, role_id)
  VALUES ('${id}', '${ws.own}', '${kind}', '${ids.member}', ${role("project_manager")});`);
  return id;
}
const archive = (kind: "project" | "teamspace", id: string, on = true) =>
  sql(
    `UPDATE app.${kind} SET archived_at = ${on ? "now()" : "NULL"} WHERE id = '${id}'`,
  );
const trashPlace = (id: string) =>
  sql(
    `INSERT INTO app.trashed_place (place_id, workspace_id, kind, deleted_by)
     SELECT id, workspace_id, kind, '${ids.member}' FROM app.place WHERE id = '${id}'`,
  );
const count = (table: string, id: string) =>
  sql(`SELECT count(*) FROM app.${table} WHERE id = '${id}'`);
const gone = (table: string, id: string) =>
  waitFor(
    async () => count(table, id),
    (left) => left === "0",
    60_000,
    200,
  );

beforeAll(async () => {
  setUp();
  // Otherwise nothing could be moved from there into the area.
  for (const place of [team.project, team.teamspace]) {
    setRole("member", "project_manager", place);
  }
  const { id } = await ok(
    call("member", "PUT", `/workspaces/${ws.own}/personal-area`),
  );
  area = { personalId: id };
  const project = await ok(
    call("member", "POST", `/workspaces/${ws.own}/projects`, {
      name: "Eigenes",
      personal: true,
    }),
    201,
  );
  own = { projectId: project.id };
  admin(`INSERT INTO app.place_member (place_id, workspace_id, kind, user_id, role_id)
    VALUES ('${id}', '${ws.own}', 'personal', '${ids.friend}', ${role("project_viewer")});`);
});
afterAll(tearDown);

describe("a board", () => {
  it("lies at one place, has a name and tells who changed it", async () => {
    const board = await create(project, "  Ablauf\n Bestellung ");
    expect(board).toMatchObject({
      name: "Ablauf Bestellung",
      version: 1,
      projectId: team.project,
      teamspaceId: null,
      personalId: null,
      createdBy: ids.member,
      updatedBy: ids.member,
      createdByToken: expect.any(String),
    });
    expect(await read(board, "colleague")).toEqual(board);

    const renamed = await ok(rename(board, "Ablauf", "colleague"));
    expect(renamed).toMatchObject({
      name: "Ablauf",
      version: 2,
      createdBy: ids.member,
      updatedBy: ids.colleague,
    });
    expect(renamed.updatedByToken).not.toBe(board.updatedByToken);
    // What it is called already is no change.
    expect(await ok(rename(renamed, "Ablauf "))).toEqual(renamed);

    // The admin only reads there and does not see the history.
    expect(await read(renamed, "admin")).toMatchObject({
      name: "Ablauf",
      updatedOn: expect.stringMatching(/^\d{4}-\d\d-\d\d$/),
      createdBy: null,
      createdByToken: null,
      createdAt: null,
      updatedBy: null,
      updatedByToken: null,
      updatedAt: null,
    });
  });

  it("refuses a name that is none, and a base", async () => {
    const board = await create(project, "Bleibt");
    for (const name of ["", " \n", "x".repeat(201), "a\u0000b"]) {
      expect(
        await status(
          call("member", "POST", `${pathOf(project)}/boards`, { name }),
        ),
      ).toBe("400 invalid_request");
      expect(await status(rename(board, name))).toBe("400 invalid_request");
    }
    const base = { projectId: team.base };
    expect(
      await status(
        call("member", "POST", `${pathOf(base)}/boards`, { name: "x" }),
      ),
    ).toBe("404 not_found");
    expect(await status(move(board, base))).toBe("404 not_found");
    expect(
      acting(
        "member",
        `INSERT INTO app.board (workspace_id, place_id, name, created_by) VALUES ('${ws.own}', '${team.base}', 'x', '${ids.member}');`,
      ),
    ).toMatch(/ERROR/);
  });

  it("gives way to a change in between, also at the same time", async () => {
    const board = await create(project, "Zuerst");
    const answers = await Promise.all([
      status(rename(board, "Eins")),
      status(rename(board, "Zwei", "colleague")),
    ]);
    expect(answers.sort()).toEqual(["200", "409 version_conflict"]);
    for (const answer of [
      rename(board, "Drei"),
      move(board, teamspace),
      remove(board),
    ]) {
      expect(await status(answer)).toBe("409 version_conflict");
    }
    // To where it is already nothing changes, but only on the current version.
    expect(await status(move(board, project))).toBe("409 version_conflict");
    const current = await read(board);
    expect(await ok(move(current, project))).toMatchObject(current);
  });

  it("is written once for a key, and in a batch", async () => {
    const key = { "Idempotency-Key": randomUUID() };
    const twice = () =>
      ok(
        call(
          "member",
          "POST",
          `${pathOf(project)}/boards`,
          { name: "Einmal" },
          key,
        ),
        201,
      );
    expect(await twice()).toEqual(await twice());

    const board = await create(project, "Im Batch");
    const { results } = await ok<{ results: { status: number }[] }>(
      call("member", "POST", "/batch", {
        operations: [
          {
            method: "POST",
            path: `/api/v1${pathOf(teamspace)}/boards`,
            body: { name: "Aus dem Batch" },
          },
          {
            atomic: true,
            operations: [
              {
                method: "PATCH",
                path: `/api/v1/boards/${board.id}`,
                body: { version: 1, name: "Nicht" },
              },
              {
                method: "PUT",
                path: `/api/v1/boards/${board.id}/place`,
                body: { version: 1, ...teamspace },
              },
            ],
          },
        ],
      }),
    );
    expect(results[0]!.status).toBe(201);
    expect(await read(board)).toEqual(board);
  });
});

describe("the lists", () => {
  it("are sorted by name, for a place and for the workspace", async () => {
    const place = { teamspaceId: newPlace("teamspace", "Liste") };
    const made: Doc[] = [];
    for (const name of ["b", "A", "c", "a"]) {
      made.push(await create(place, name));
    }
    const path = `${pathOf(place)}/boards`;
    const names: unknown[] = [];
    let cursor: string | null = null;
    do {
      const page: Listing = await list(
        `${path}?limit=3${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`,
      );
      expect(Object.keys(page.data[0]!)).toEqual(["id", "name", "version"]);
      names.push(...page.data.map(({ name }) => String(name).toLowerCase()));
      cursor = page.nextCursor;
    } while (cursor);
    expect(names).toEqual(["a", "a", "b", "c"]);

    const all = (await list(`/workspaces/${ws.own}/boards?limit=100`)).data;
    for (const { id } of made) {
      expect(all.find((board) => board.id === id)).toMatchObject({
        projectId: null,
        teamspaceId: place.teamspaceId,
        personalId: null,
      });
    }
    // Nobody else is in that teamspace, but owners of the workspace reach it.
    expect(await idsIn(path, "owner")).toHaveLength(4);
    expect(await status(call("colleague", "GET", path))).toBe("404 not_found");
    expect(
      await idsIn(`/workspaces/${ws.own}/boards`, "colleague"),
    ).not.toContain(made[0]!.id);
    expect(await status(call("member", "GET", `${path}?cursor=eyJ9`))).toBe(
      "400 invalid_request",
    );
  });
});

describe("access", () => {
  /** Every operation on a live board and one in the trash, none of which may change them. */
  const attempts = async (live: Doc, trashed: Doc, place: Place, who: Who) => {
    const answers: Record<string, string> = {};
    const target = "projectId" in place ? teamspace : project;
    for (const [name, response] of Object.entries({
      read: () => call(who, "GET", `/boards/${live.id}`),
      list: () => call(who, "GET", `${pathOf(place)}/boards`),
      trash: () => call(who, "GET", `${pathOf(place)}/trash/boards`),
      create: () =>
        call(who, "POST", `${pathOf(place)}/boards`, { name: "Fremd" }),
      rename: () => rename(live, "Fremd", who),
      preview: () => preview("place", live, target, who),
      move: () => move(live, target, who),
      remove: () => remove(live, who),
      restore: () => restore(trashed, {}, who),
      restorePreview: () => preview("restore", trashed, target, who),
      readTrashed: () => call(who, "GET", `/boards/${trashed.id}`),
    })) {
      answers[name] = await status(response());
    }
    return answers;
  };
  const all = (answer: string) =>
    Object.fromEntries(
      [
        "read",
        "list",
        "trash",
        "create",
        "rename",
        "preview",
        "move",
        "remove",
        "restore",
        "restorePreview",
        "readTrashed",
      ].map((name) => [name, answer]),
    );
  const reading = {
    ...all("403 forbidden"),
    read: "200",
    list: "200",
    restore: "404 not_found",
    restorePreview: "404 not_found",
    readTrashed: "404 not_found",
  };

  it("follows the role in the place", async () => {
    const live = await create(project, "Geschützt");
    const trashed = await ok(remove(await create(project, "Gelöscht")));
    const before = [await read(live), await idsIn(`${pathOf(project)}/boards`)];
    expect(await attempts(live, trashed, project, "admin")).toEqual(reading);
    for (const who of ["guest", "outsider", "instance"] as const) {
      expect(await attempts(live, trashed, project, who), who).toEqual(
        all("404 not_found"),
      );
    }
    for (const who of ["outsider", "instance"] as const) {
      expect(
        await status(call(who, "GET", `/workspaces/${ws.own}/boards`)),
      ).toBe("404 not_found");
    }
    expect(await idsIn(`/workspaces/${ws.own}/boards`, "guest")).toEqual([]);
    expect([
      await read(live),
      await idsIn(`${pathOf(project)}/boards`),
    ]).toEqual(before);
    // The other member who edits there may do all of it.
    await ok(restore(trashed, {}, "colleague"));
    expect(
      await status(call({ token: "bkt_none" }, "GET", `/boards/${live.id}`)),
    ).toBe("401 unauthenticated");
  });

  it("tells nobody of a personal area or what is in it", async () => {
    for (const place of [area, own]) {
      const start = await cursorOf("owner");
      const live = await create(place, "Privat");
      const trashed = await ok(remove(await create(place, "Privat weg")));
      for (const who of [
        "owner",
        "admin",
        "colleague",
        "guest",
        "outsider",
        "instance",
      ] as const) {
        expect(await attempts(live, trashed, place, who), who).toEqual(
          all("404 not_found"),
        );
      }
      for (const who of ["owner", "admin", "colleague"] as const) {
        const listed = await idsIn(`/workspaces/${ws.own}/boards`, who);
        expect(listed).not.toContain(live.id);
      }
      expect(await since(start, "owner")).toEqual([]);
      expect(await idsIn(`/workspaces/${ws.own}/boards`)).toContain(live.id);
      // As a number neither: what a shorter time in the trash would end.
      const loss = () =>
        sql(
          `SELECT coalesce(app.unconfirmed_trash_loss('${ws.own}', 1, '365', true, NULL), 0)`,
        );
      const before = loss();
      sql(
        `UPDATE app.board SET deleted_at = now() - interval '2 days' WHERE id = '${trashed.id}'`,
      );
      expect(loss()).toBe(before);
      sql(`DELETE FROM app.board WHERE id = '${trashed.id}'`);
      const known = `SELECT 'known ' || count(*) FROM app.purged WHERE id = '${trashed.id}';`;
      expect(acting("owner", known)).toContain("known 0");
      expect(acting("member", known)).toContain("known 1");
    }
    // The friend was only invited to read the area, not the project in it.
    const live = await create(area, "Gezeigt");
    const trashed = await ok(remove(await create(area, "Nicht gezeigt")));
    expect(await attempts(live, trashed, area, "friend")).toEqual(reading);
    expect(await status(call("friend", "GET", `${pathOf(own)}/boards`))).toBe(
      "404 not_found",
    );
  });

  it("does not come with a shared page", async () => {
    const board = await create(teamspace, "Neben der Seite");
    admin(`INSERT INTO app.page_share (id, page_id, place_id, workspace_id, user_id, role_id, subpages)
      VALUES ('${randomUUID()}', '${team.page}', '${team.teamspace}', '${ws.own}', '${ids.guest}', ${role("project_editor")}, true);`);
    expect(await status(call("guest", "GET", `/boards/${board.id}`))).toBe(
      "404 not_found",
    );
    expect(
      await status(call("guest", "GET", `${pathOf(teamspace)}/boards`)),
    ).toBe("404 not_found");
    expect(await idsIn(`/workspaces/${ws.own}/boards`, "guest")).toEqual([]);
  });

  it("keeps a token to its places", async () => {
    const here = await create(project, "Hier");
    const there = await create(teamspace, "Dort");
    const mine = await create(area, "Meins");
    const inOwn = await create(own, "Im eigenen Projekt");
    const everywhere = `/workspaces/${ws.own}/boards`;

    const single = newToken(
      "workspace_ids, project_ids",
      `'{}', ARRAY['${team.project}']::uuid[]`,
    );
    expect(await read(here, single)).toMatchObject({ id: here.id });
    for (const board of [there, mine, inOwn]) {
      expect(await status(call(single, "GET", `/boards/${board.id}`))).toBe(
        "404 not_found",
      );
    }
    const seen = await idsIn(everywhere, single);
    expect(seen).toContain(here.id);
    for (const { id } of [there, mine, inOwn]) expect(seen).not.toContain(id);
    expect(await status(move(here, teamspace, single))).toBe("404 not_found");
    expect(await status(preview("place", here, teamspace, single))).toBe(
      "404 not_found",
    );

    const withoutArea = newToken("excludes_personal", "true");
    const team_ = await idsIn(everywhere, withoutArea);
    expect(team_).toEqual(expect.arrayContaining([here.id, there.id]));
    for (const { id } of [mine, inOwn]) expect(team_).not.toContain(id);
    expect(await status(move(here, area, withoutArea))).toBe("404 not_found");

    const reader = newToken("read_only", "true");
    expect(await read(here, reader)).toMatchObject({ id: here.id });
    expect(await status(preview("place", here, teamspace, reader))).toBe("200");
    expect(await status(rename(here, "Nein", reader))).toBe(
      "403 token_read_only",
    );
  });

  it("is closed to the runtime role outside of the operations", async () => {
    const live = await create(project, "Zeile");
    const trashed = await ok(remove(await create(project, "Zeile weg")));
    const one = (id: string) =>
      `SELECT 'found ' || count(*) FROM app.board WHERE id = '${id}';`;
    expect(acting("member", one(live.id))).toContain("found 1");
    expect(acting("member", one(trashed.id))).toContain("found 0");
    expect(acting("outsider", one(live.id))).toContain("found 0");
    expect(psqlSession("buketz_app", one(live.id))).toContain("found 0");
    const open = "SELECT set_config('buketz.board_trash', 'on', true);";
    expect(acting("member", open + one(trashed.id))).toContain("found 1");
    expect(acting("admin", open + one(trashed.id))).toContain("found 0");
    for (const who of ["admin", "outsider"] as const) {
      const out = acting(
        who,
        `WITH u AS (UPDATE app.board SET name = 'x' WHERE id = '${live.id}' RETURNING 1) SELECT 'changed ' || count(*) FROM u;
WITH d AS (DELETE FROM app.board WHERE id = '${live.id}' RETURNING 1) SELECT 'deleted ' || count(*) FROM d;
INSERT INTO app.board (workspace_id, place_id, name, created_by) VALUES ('${ws.own}', '${team.project}', 'x', '${ids[who]}');`,
      );
      expect(out, who).toContain("changed 0");
      expect(out, who).toContain("deleted 0");
      expect(out, who).toMatch(/ERROR/);
    }
  });
});

describe("the state of the place", () => {
  it.each(["project", "teamspace"] as const)(
    "an archived %s is only read",
    async (kind) => {
      const id = newPlace(kind, "Archiv");
      const place =
        kind === "project" ? { projectId: id } : { teamspaceId: id };
      const live = await create(place, "Bleibt");
      const trashed = await ok(remove(await create(place, "Weg")));
      const outside = await create(project, "Draußen");
      archive(kind, id);

      expect(await read(live)).toEqual(live);
      expect(await idsIn(`${pathOf(place)}/boards`)).toEqual([live.id]);
      expect(await idsIn(`${pathOf(place)}/trash/boards`)).toEqual([
        trashed.id,
      ]);
      for (const answer of [
        () => call("member", "POST", `${pathOf(place)}/boards`, { name: "x" }),
        () => rename(live, "x"),
        () => move(live, project),
        () => preview("place", live, project),
        () => remove(live),
        () => restore(trashed),
        () => restore(trashed, project),
        () => preview("restore", trashed, project),
        () => move(outside, place),
        () => preview("place", outside, place),
      ]) {
        expect(await status(answer())).toBe("409 conflict");
      }
      expect(
        acting(
          "member",
          `UPDATE app.board SET name = 'x' WHERE id = '${live.id}';`,
        ),
      ).toMatch(/ERROR/);

      archive(kind, id, false);
      await ok(restore(trashed));
      await ok(rename(live, "Wieder offen"));
    },
  );

  it("a deleted place takes its boards along, and at the end for good", async () => {
    const id = newPlace("project", "Weg");
    const place = { projectId: id };
    const live = await create(place, "Mit weg");
    const trashed = await ok(remove(await create(place, "Schon weg")));
    const boards = `SELECT count(*) FROM app.board WHERE place_id = '${id}'`;
    trashPlace(id);
    for (const who of ["member", "owner"] as const) {
      expect(await status(call(who, "GET", `/boards/${live.id}`))).toBe(
        "404 not_found",
      );
      expect(await status(call(who, "GET", `${pathOf(place)}/boards`))).toBe(
        "404 not_found",
      );
      expect(await idsIn(`/workspaces/${ws.own}/boards`, who)).not.toContain(
        live.id,
      );
      for (const answer of [
        rename(live, "x", who),
        restore(trashed, {}, who),
        restore(trashed, project, who),
      ]) {
        expect(await status(answer)).toBe("404 not_found");
      }
    }
    expect(sql(boards)).toBe("2");

    sql(
      `UPDATE app.trashed_place SET deleted_at = now() - interval '31 days' WHERE place_id = '${id}'`,
    );
    psql("buketz_app", "INSERT INTO job (type) VALUES ('places.purge')");
    expect(await gone("place", id)).toBe("0");
    expect(sql(boards)).toBe("0");
    expect(count("purged", live.id)).toBe("1");
  });

  it("does not tell of the boards of a private project that ends", async () => {
    const { id } = await ok(
      call("member", "POST", `/workspaces/${ws.own}/projects`, {
        name: "Eigenes, kurz",
        personal: true,
      }),
      201,
    );
    const board = await create({ projectId: id }, "Privat");
    trashPlace(id);
    sql(
      `UPDATE app.trashed_place SET deleted_at = now() - interval '31 days' WHERE place_id = '${id}'`,
    );
    psql("buketz_app", "INSERT INTO job (type) VALUES ('places.purge')");
    expect(await gone("place", id)).toBe("0");
    expect(count("board", board.id)).toBe("0");
    expect(count("purged", board.id)).toBe("1");
    expect(
      acting(
        "owner",
        `SELECT 'known ' || count(*) FROM app.purged WHERE id = '${board.id}';`,
      ),
    ).toContain("known 0");
  });
});

describe("moving", () => {
  it("says before who gets and who loses access", async () => {
    const board = await create(area, "Umzug");
    const names = (readers: unknown) =>
      (readers as { id: string }[]).map(({ id }) => id).sort();
    const into = await ok(preview("place", board, project));
    expect(names(into.newReaders)).toEqual(
      [ids.colleague, ids.admin, ids.owner].sort(),
    );
    expect(names(into.losingReaders)).toEqual([ids.friend]);
    expect(await read(board)).toEqual(board);

    const moved = await ok(move(board, project));
    expect(moved).toMatchObject({
      id: board.id,
      projectId: team.project,
      personalId: null,
      version: 2,
    });
    expect(moved).toMatchObject(await read(moved, "colleague"));
    expect(await status(call("friend", "GET", `/boards/${board.id}`))).toBe(
      "404 not_found",
    );
    const back = await ok(preview("place", moved, area));
    expect(names(back.newReaders)).toEqual([ids.friend]);
    expect(names(back.losingReaders)).toEqual(names(into.newReaders));
    // Between two places of the team with the same members nobody notices.
    expect(await ok(preview("place", moved, teamspace))).toMatchObject({
      newReaders: [],
      losingReaders: [],
    });
  });

  it("needs the right in both places of one workspace", async () => {
    const board = await create(project, "Bleibt hier");
    const hidden = { teamspaceId: newPlace("teamspace", "Verborgen") };
    const foreign = randomUUID();
    admin(`INSERT INTO app.project (id, workspace_id, name) VALUES ('${foreign}', '${ws.other}', 'Fremd');
INSERT INTO app.workspace_member (workspace_id, user_id, role_id) VALUES ('${ws.other}', '${ids.member}', ${role("member")});
INSERT INTO app.place_member (place_id, workspace_id, kind, user_id, role_id)
  VALUES ('${foreign}', '${ws.other}', 'project', '${ids.member}', ${role("project_manager")});`);
    const readOnly = { teamspaceId: newPlace("teamspace", "Nur lesen") };
    admin(`INSERT INTO app.place_member (place_id, workspace_id, kind, user_id, role_id)
      VALUES ('${readOnly.teamspaceId}', '${ws.own}', 'teamspace', '${ids.colleague}', ${role("project_viewer")});`);
    for (const [target, who, answer] of [
      [hidden, "colleague", "404 not_found"],
      [area, "colleague", "404 not_found"],
      [{ projectId: foreign }, "member", "404 not_found"],
      [{ projectId: randomUUID() }, "member", "404 not_found"],
      [readOnly, "colleague", "403 forbidden"],
    ] as [Place, Name, string][]) {
      expect(await status(preview("place", board, target, who))).toBe(answer);
      expect(await status(move(board, target, who))).toBe(answer);
    }
    expect(await read(board)).toEqual(board);
  });
});

describe("the trash", () => {
  it("brings a board back to its place or to another one", async () => {
    const board = await create(project, "Hin und zurück");
    const deleted = await ok(remove(board, "colleague"));
    expect(deleted).toMatchObject({
      id: board.id,
      name: "Hin und zurück",
      version: 2,
      deletedAt: expect.any(String),
      restorableUntil: expect.any(String),
      deletedBy: {
        type: "agent",
        tokenName: "privat",
        account: { id: ids.colleague },
      },
    });
    const trash = `${pathOf(project)}/trash/boards`;
    expect(
      (await list(`${trash}?limit=100`)).data.find(({ id }) => id === board.id),
    ).toEqual(deleted);
    expect(await status(call("member", "GET", `/boards/${board.id}`))).toBe(
      "404 not_found",
    );
    for (const answer of [
      rename(deleted, "x"),
      move(deleted, teamspace),
      remove(deleted),
    ]) {
      expect(await status(answer)).toBe("404 not_found");
    }
    expect(await status(restore(board))).toBe("409 version_conflict");

    const back = await ok(restore(deleted));
    expect(back).toMatchObject({ projectId: team.project, version: 3 });
    expect(await idsIn(trash)).not.toContain(board.id);
    expect(await status(restore(deleted))).toBe("404 not_found");

    const again = await ok(remove(back));
    expect(await status(restore(again, area, "colleague"))).toBe(
      "404 not_found",
    );
    const readers = await ok(preview("restore", again, area));
    expect(readers.newReaders).toEqual([
      expect.objectContaining({ id: ids.friend, external: false }),
    ]);
    expect(await ok(restore(again, area))).toMatchObject({
      personalId: area.personalId,
      projectId: null,
    });
    expect(await status(call("colleague", "GET", `/boards/${board.id}`))).toBe(
      "404 not_found",
    );
  });

  it("ends after the time of the workspace", async () => {
    const over = await ok(remove(await create(project, "Vorbei")));
    const young = await ok(remove(await create(project, "Noch da")));
    const age = (board: Doc, ago: string) =>
      sql(
        `UPDATE app.board SET deleted_at = now() - interval '${ago}' WHERE id = '${board.id}'`,
      );
    age(over, "30 days 1 minute");
    age(young, "29 days 23 hours");
    const left = await idsIn(`${pathOf(project)}/trash/boards`);
    expect(left).toContain(young.id);
    expect(left).not.toContain(over.id);
    const outdated = { ...over, version: Number(over.version) + 1 };
    expect(await status(restore(outdated))).toBe("404 not_found");
    // What a shorter time would end at once has to be confirmed.
    expect(
      sql(
        `SELECT app.unconfirmed_trash_loss('${ws.own}', 29, '365', true, NULL)`,
      ),
    ).toBe("1");

    const start = await cursorOf("colleague");
    psql("buketz_app", "INSERT INTO job (type) VALUES ('boards.purge')");
    expect(await gone("board", over.id)).toBe("0");
    expect(count("purged", over.id)).toBe("1");
    expect(count("board", young.id)).toBe("1");
    expect(await since(start, "colleague")).toEqual([
      expect.objectContaining({ type: "board", id: over.id, kind: "delete" }),
    ]);
  });

  it("forgets the name of a token whose account is deleted", async () => {
    const board = await ok(remove(await create(project, "Agent")));
    sql(
      `UPDATE app.agent SET name = 'Gelöschtes Token' WHERE id = (SELECT agent_id FROM app.api_token WHERE token_hash = '${tokens.member.hash}')`,
    );
    const { data } = await list(`${pathOf(project)}/trash/boards?limit=100`);
    expect(data.find(({ id }) => id === board.id)).toMatchObject({
      version: board.version,
      deletedBy: { tokenName: "Gelöschtes Token" },
    });
  });
});

describe("the changes", () => {
  it("name a board where it is and end where it was", async () => {
    const start = await cursorOf("colleague");
    const atHome = await cursorOf("friend");
    const board = await create(project, "Verfolgt");
    const renamed = await ok(rename(board, "Verfolgt 2"));
    const moved = await ok(move(renamed, teamspace));
    const deleted = await ok(remove(moved));
    const restored = await ok(restore(deleted));
    await ok(move(restored, area));
    // A refused change and one that changes nothing tell nothing.
    await status(rename(board, "Verfolgt 3"));

    const entry = (kind: string, version: number, place: Place) => ({
      type: "board",
      id: board.id,
      projectId: null,
      ...place,
      kind,
      version,
    });
    const seen = await since(start, "colleague");
    expect(seen).toEqual([
      entry("upsert", 1, project),
      entry("upsert", 2, project),
      entry("delete", 3, project),
      entry("upsert", 3, teamspace),
      entry("delete", 4, teamspace),
      entry("upsert", 5, teamspace),
      entry("delete", 6, teamspace),
    ]);
    // The friend sees the personal area alone.
    expect(await since(atHome, "friend")).toEqual([entry("upsert", 6, area)]);
    expect(
      await status(call("outsider", "GET", `${changes}?after=${start}`)),
    ).toBe("404 not_found");
  });
});
