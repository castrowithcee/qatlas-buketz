import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { decode } from "@toon-format/toon";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { BoardDocument, MAX_ELEMENTS } from "@/lib/boards/format";
import {
  acting,
  admin,
  call,
  ids,
  ok,
  role,
  setUp,
  sql,
  status,
  tearDown,
  team,
  ws,
  type Doc,
  type Name,
} from "./persoenlicher-bereich-daten";
import { baseUrl, compose, psqlSession, waitFor } from "./stack";

// What is on a board, over the API. The member and the colleague edit in the places of the team, the
// admin only reads there. A call with a token is one of an agent, people have a session.

type Element = Record<string, unknown> & { id: string; type: string };
type Written = {
  revision: number;
  added: string[];
  changed: string[];
  removed: string[];
  refs: Record<string, string>;
};
type Overview = { data: Element[]; nextCursor: string | null };
type File = Record<string, unknown> & {
  elements: Element[];
  appState: Record<string, unknown>;
};
type Version = {
  number: number;
  boardName: string;
  reason: string;
  name: string | null;
  revision: number;
  actors: { type: string; account: { id: string } | null }[];
};

const project = `/projects/${team.project}`;
const teamspace = `/teamspaces/${team.teamspace}`;
let area = ""; // of the member
const cookies = {} as Record<
  "member" | "colleague" | "admin" | "outsider",
  string
>;

const create = (name = "Brett", place = project) =>
  ok(call("member", "POST", `${place}/boards`, { name }), 201);
const at = (revision: number) => ({ "If-Match": `"${revision}"` });
const draw = (
  board: Doc,
  drawing: object,
  who: Name = "member",
  headers: Record<string, string> = {},
) => call(who, "POST", `/boards/${board.id}/elements`, drawing, headers);
const drawn = (...input: Parameters<typeof draw>) =>
  ok<Written>(draw(...input));
/** The same by a person in the browser. */
const asPerson = (
  who: keyof typeof cookies,
  method: string,
  path: string,
  body?: object,
) =>
  fetch(new URL(`/api/v1${path}`, baseUrl), {
    method,
    headers: {
      Cookie: cookies[who],
      Origin: new URL(baseUrl).origin,
      "Idempotency-Key": randomUUID(),
      "Content-Type": "application/json",
    },
    body: JSON.stringify(body),
  });
const read = <T = Overview>(board: Doc, what: string, who: Name = "member") =>
  ok<T>(call(who, "GET", `/boards/${board.id}/${what}`));
const boardOf = (board: Doc) =>
  ok(call("member", "GET", `/boards/${board.id}`));
const overview = async (board: Doc) =>
  (await read(board, "elements?limit=100")).data;
const elementOf = (board: Doc, id: string) =>
  read<Element>(board, `elements/${id}`);
const replace = (
  board: Doc,
  file: object,
  revision: number,
  who: Name = "member",
) => call(who, "PUT", `/boards/${board.id}/content`, file, at(revision));
const versionsOf = async (board: Doc) =>
  (
    await read<{ data: Version[] }>(
      board,
      "versions?limit=100&fields=number,boardName,reason,name,revision,actors",
    )
  ).data;
const errorOf = async (response: Promise<Response>) => {
  const answer = await response;
  const { error } = await answer.json();
  return { status: answer.status, ...error };
};
const refused = async (response: Promise<Response>) => {
  const { status, code } = await errorOf(response);
  return `${status} ${code}`;
};
/** Runs a job of the board now and waits for what it leaves behind. */
async function runJob(
  board: Doc,
  type: string,
  isDone: () => boolean,
): Promise<void> {
  sql(
    `UPDATE app.job SET run_at = 'epoch' WHERE type = '${type}' AND key = '${board.id}' AND status = 'queued'`,
  );
  expect(
    await waitFor(
      async () => isDone(),
      (done) => done,
      30_000,
      200,
    ),
  ).toBe(true);
}
/** Lets the last checkpoint of the board hold this document. */
const seed = (board: Doc, state: Uint8Array) =>
  admin(
    `UPDATE app.board_state SET state = '\\x${Buffer.from(state).toString("hex")}' WHERE board_id = '${board.id}';
UPDATE app.board_head SET state_bytes = ${state.length} WHERE board_id = '${board.id}';`,
  );

beforeAll(async () => {
  setUp();
  ({ id: area } = await ok(
    call("member", "PUT", `/workspaces/${ws.own}/personal-area`),
  ));
  const secret = compose([
    "exec",
    "-T",
    "app",
    "printenv",
    "BETTER_AUTH_SECRET",
  ]).trim();
  for (const who of ["member", "colleague", "admin", "outsider"] as const) {
    const token = randomBytes(24).toString("hex");
    const signature = createHmac("sha256", secret)
      .update(token)
      .digest("base64");
    cookies[who] =
      `qatlas-one.session_token=${encodeURIComponent(`${token}.${signature}`)}`;
    admin(
      `INSERT INTO app.auth_session (id, expires_at, token, updated_at, user_id)
         VALUES ('${randomUUID()}', now() + interval '1 hour', '${token}', now(), '${ids[who]}');`,
    );
  }
});
afterAll(tearDown);

describe("an agent", () => {
  it("draws a flow chart over the API alone and reads it back", async () => {
    const board = await create("Bestellung");
    const answer = await drawn(board, {
      add: [
        { type: "ellipse", ref: "start", text: "Bestellung", x: 0, y: 0 },
        { type: "diamond", ref: "check", text: "Auf Lager?", x: 0, y: 200 },
        { type: "rectangle", ref: "send", text: "Versenden", x: 0, y: 500 },
        { type: "arrow", from: "start", to: "check" },
        { type: "arrow", ref: "yes", from: "check", to: "send", text: "Ja" },
      ],
    });
    expect(answer).toMatchObject({ revision: 1, changed: [], removed: [] });
    // Four labels as well.
    expect(answer.added).toHaveLength(9);
    expect(JSON.stringify(answer)).not.toContain("Bestellung");
    const { start, check, send, yes } = answer.refs;

    const list = await call("member", "GET", `/boards/${board.id}/elements`);
    expect(list.headers.get("etag")).toBe('"1"');
    const { data } = (await list.json()) as Overview;
    expect(
      data.map(({ type, text, from, to }) => [type, text, from, to]),
    ).toEqual([
      ["ellipse", "Bestellung", null, null],
      ["diamond", "Auf Lager?", null, null],
      ["rectangle", "Versenden", null, null],
      ["arrow", null, start, check],
      ["arrow", "Ja", check, send],
    ]);
    const toon = await call(
      "admin",
      "GET",
      `/boards/${board.id}/elements?format=toon`,
    );
    expect(decode(await toon.text())).toEqual({ data, nextCursor: null });

    const first = await read(
      board,
      "elements?type=arrow,diamond&limit=2&fields=id,type",
    );
    expect(first.data.map(({ type }) => type)).toEqual(["diamond", "arrow"]);
    const next = await read(
      board,
      `elements?type=arrow,diamond&limit=2&fields=id&cursor=${first.nextCursor}`,
    );
    expect(next).toEqual({ data: [{ id: yes }], nextCursor: null });

    const file = await read<File>(board, "content");
    expect(file).toMatchObject({ type: "excalidraw", version: 2, files: {} });
    expect(file.elements).toHaveLength(9);
    expect(
      file.elements.filter(({ text }) => text).map(({ text }) => text),
    ).toEqual(expect.arrayContaining(["Auf Lager?", "Versenden", "Ja"]));

    const svg = await call("member", "GET", `/boards/${board.id}/svg`);
    expect(svg.headers.get("content-type")).toBe(
      "image/svg+xml; charset=utf-8",
    );
    expect(await svg.text()).toMatch(/^<svg .*Auf Lager\?.*Versenden/s);
    expect(await boardOf(board)).toMatchObject({ revision: 1, version: 1 });

    const moved = await drawn(board, {
      change: [{ id: send, x: 400 }],
      remove: [start],
    });
    // The shape with its label, the arrow to it with its own, and the one that lost its start.
    expect(moved.removed).toHaveLength(2);
    expect(moved.changed).toEqual(expect.arrayContaining([send, yes]));
    expect(await elementOf(board, send!)).toMatchObject({ x: 400, y: 500 });
  });

  it("writes once for a key", async () => {
    const board = await create();
    const key = { "Idempotency-Key": randomUUID() };
    const once = () =>
      drawn(board, { add: [{ type: "text", text: "Eins" }] }, "member", key);
    expect(await once()).toEqual(await once());
    expect(await overview(board)).toHaveLength(1);
    expect(
      await refused(draw(board, { add: [{ type: "line" }] }, "member", key)),
    ).toBe("422 idempotency_key_reused");
  });

  it("learns what is wrong, and nothing is written", async () => {
    const board = await create();
    const { refs } = await drawn(board, {
      add: [{ type: "rectangle", ref: "a" }],
    });
    const a = refs.a!;
    for (const [drawing, answer] of [
      [{ add: [{ type: "circle" }] }, "400 invalid_request"],
      [{ add: [{ type: "text", size: 3 }] }, "400 invalid_request"],
      [{ add: [{ type: "image" }] }, "400 invalid_request"],
      [{ change: [{ id: a, to: a }] }, "400 invalid_request"],
      [{ add: [{ type: "arrow", from: a, to: "b" }] }, "422 unknown_element"],
      [{ change: [{ id: a, x: 1 }], remove: ["b"] }, "422 unknown_element"],
      [
        { add: Array.from({ length: 501 }, () => ({ type: "line" })) },
        "413 too_large",
      ],
    ] as const) {
      expect(await refused(draw(board, drawing))).toBe(answer);
    }
    expect(await overview(board)).toMatchObject([{ id: a, x: 0 }]);
  });
});

describe("two at the same element", () => {
  const shapeOn = async (board: Doc) => {
    const add = [{ type: "rectangle", ref: "a", strokeColor: "#000" }];
    return (await drawn(board, { add })).refs.a!;
  };

  it("keep both what they change in different fields", async () => {
    const board = await create();
    const id = await shapeOn(board);
    await Promise.all([
      drawn(board, { change: [{ id, x: 50 }] }),
      drawn(board, { change: [{ id, strokeColor: "#f00" }] }, "colleague"),
      drawn(board, { change: [{ id, opacity: 40 }] }),
    ]);
    expect(await elementOf(board, id)).toMatchObject({
      x: 50,
      strokeColor: "#f00",
      opacity: 40,
    });
    expect((await boardOf(board)).revision).toBe(4);
  });

  it("get one of both in the same field, unless they name what they have seen", async () => {
    const board = await create();
    const id = await shapeOn(board);
    const answers = await Promise.all(
      (["member", "colleague"] as const).map((who, n) =>
        draw(board, { change: [{ id, opacity: 10 + n }] }, who),
      ),
    );
    expect(answers.map(({ status }) => status)).toEqual([200, 200]);
    expect([10, 11]).toContain((await elementOf(board, id)).opacity);

    const late = (drawing: object) => draw(board, drawing, "member", at(1));
    expect(
      await errorOf(late({ change: [{ id, opacity: 50, x: 9 }] })),
    ).toMatchObject({
      status: 409,
      code: "element_conflict",
      elements: [{ id, field: "opacity" }],
    });
    expect(await errorOf(late({ remove: [id] }))).toMatchObject({
      code: "element_conflict",
      elements: [{ id, field: "opacity" }],
    });
    expect((await elementOf(board, id)).x).toBe(0);
    await ok(late({ change: [{ id, strokeColor: "#0f0" }] }));

    await drawn(board, { remove: [id] }, "colleague");
    expect(
      await errorOf(late({ change: [{ id, roughness: 0 }] })),
    ).toMatchObject({
      code: "element_conflict",
      elements: [{ id, field: null }],
    });
    // Without a revision nobody knows that it was there.
    expect(await refused(draw(board, { change: [{ id, x: 1 }] }))).toBe(
      "422 unknown_element",
    );
    expect(await refused(draw(board, {}, "member", at(99)))).toBe(
      "400 invalid_request",
    );
  });

  it("have a day for a change that is based on an older revision", async () => {
    const board = await create();
    const id = await shapeOn(board);
    await drawn(board, { change: [{ id, x: 1 }] });
    sql(
      `UPDATE app.board_change SET created_at = now() - interval '25 hours' WHERE board_id = '${board.id}'`,
    );
    const change = { change: [{ id, opacity: 50 }] };
    expect(await refused(draw(board, change, "member", at(1)))).toBe(
      "409 revision_expired",
    );
    await ok(draw(board, change, "member", at(2)));
  });
});

describe("the file", () => {
  it("replaces only what it changes", async () => {
    const board = await create();
    const { refs } = await drawn(board, {
      add: [
        { type: "rectangle", ref: "a", text: "Bleibt" },
        { type: "rectangle", ref: "b" },
      ],
    });
    const file = await read<File>(board, "content");
    // Sent as it was read, it changes nothing.
    expect(await ok(replace(board, file, 1))).toMatchObject({
      revision: 1,
      added: [],
      changed: [],
      removed: [],
    });

    const others = await ok<Written>(
      asPerson("colleague", "POST", `/boards/${board.id}/elements`, {
        add: [{ type: "text", text: "Von anderen" }],
        change: [{ id: refs.a, opacity: 30 }],
      }),
    );
    const written = await ok(
      replace(
        board,
        {
          ...file,
          elements: [
            ...file.elements
              .filter(({ id }) => id !== refs.b)
              .map((it) => (it.id === refs.a ? { ...it, x: 77 } : it)),
            { id: "new", type: "hologram", x: 1, y: 2, beam: { on: true } },
          ],
          appState: { viewBackgroundColor: "#ffc9c9", gridModeEnabled: true },
        },
        1,
      ),
    );
    expect(written).toEqual({
      revision: 3,
      version: 2,
      name: "Brett",
      added: ["new"],
      changed: [refs.a],
      removed: [refs.b],
    });
    expect(await elementOf(board, refs.a!)).toMatchObject({
      x: 77,
      opacity: 30,
    });
    expect(await elementOf(board, others.added[0]!)).toBeTruthy();
    const now = await read<File>(board, "content");
    expect(now.elements.find(({ id }) => id === "new")).toMatchObject({
      type: "hologram",
      beam: { on: true },
    });
    expect(now.appState).toMatchObject({
      viewBackgroundColor: "#ffc9c9",
      gridModeEnabled: true,
    });
    expect((await versionsOf(board)).map(({ reason }) => reason)).toContain(
      "before_replace",
    );

    const old = file.elements.map((it) =>
      it.id === refs.a ? { ...it, opacity: 90 } : it,
    );
    expect(
      await errorOf(replace(board, { ...file, elements: old }, 1)),
    ).toMatchObject({
      status: 409,
      code: "element_conflict",
      elements: [{ id: refs.a, field: "opacity" }],
    });
  });

  it("is refused when it is none, or without the revision", async () => {
    const board = await create();
    const file = await read<File>(board, "content");
    const image = { id: "i", type: "image", fileId: "f1" };
    for (const [change, answer] of [
      [{ type: "other" }, "422 invalid_content"],
      [{ version: 3 }, "422 invalid_content"],
      [
        { elements: [{ id: "a", type: "text", x: "1" }] },
        "422 invalid_content",
      ],
      [{ elements: [{ id: "../a", type: "text" }] }, "422 invalid_content"],
      [
        {
          elements: [image],
          files: { f1: { dataURL: "data:image/png;base64,AAAA" } },
        },
        "422 unsupported_image",
      ],
      [{ elements: [image] }, "422 unknown_file"],
      [{ elements: [{ ...image, fileId: randomUUID() }] }, "422 unknown_file"],
    ] as const) {
      expect(await refused(replace(board, { ...file, ...change }, 0))).toBe(
        answer,
      );
    }
    const path = `/boards/${board.id}/content`;
    expect(await refused(call("member", "PUT", path, file))).toBe(
      "400 invalid_request",
    );
    expect(await refused(call("member", "PUT", path, "{", at(0)))).toBe(
      "400 invalid_request",
    );
    expect((await boardOf(board)).revision).toBe(0);
  });
});

describe("an image", () => {
  it("shows only a file of the place that its author may see", async () => {
    const image = (file: string) => ({ add: [{ type: "image", file }] });
    const here = await create("Mit Bild", teamspace);
    const { added } = await drawn(here, image(team.file));
    expect(await elementOf(here, added[0]!)).toMatchObject({
      type: "image",
      customData: { file: team.file },
    });
    const svg = await call("admin", "GET", `/boards/${here.id}/svg`);
    expect(await svg.text()).toContain(`/api/v1/files/${team.file}/content`);

    // There is no telling a file elsewhere from none at all.
    const elsewhere = await create();
    const none = randomUUID();
    const messageOf = async (file: string) => {
      const error = await errorOf(draw(elsewhere, image(file)));
      expect(error).toMatchObject({ status: 422, code: "unknown_file" });
      return error.message.replace(file, "");
    };
    expect(await messageOf(team.file)).toBe(await messageOf(none));

    const same = await ok(
      call("member", "POST", `/boards/${here.id}/duplicate`, {}),
      201,
    );
    expect(same).toMatchObject({ name: "Mit Bild", revision: 1 });
    expect(await overview(same)).toEqual(await overview(here));
  });
});

describe("access", () => {
  const READS = [
    "elements",
    "content",
    "svg",
    "versions",
    "versions/1/elements",
    "versions/1/content",
    "versions/1/svg",
    "versions/compare?from=1&to=1",
  ];
  const writes = (board: Doc, id: string, who: Name) => [
    draw(board, { change: [{ id, x: 1 }] }, who),
    replace(board, { type: "excalidraw", version: 2, elements: [] }, 1, who),
    call(who, "POST", `/boards/${board.id}/versions`, { name: "x" }),
    call(who, "POST", `/boards/${board.id}/versions/1/restore`, {}),
    call(who, "PATCH", `/boards/${board.id}`, {
      version: 1,
      background: "#000",
    }),
  ];

  it("follows the role in the place", async () => {
    const board = await create("Rechte");
    const { added } = await drawn(board, { add: [{ type: "rectangle" }] });
    const id = added[0]!;
    // The admin only reads there, without the history.
    for (const what of READS) {
      expect(
        await status(call("admin", "GET", `/boards/${board.id}/${what}`)),
        what,
      ).toBe(what.startsWith("versions") ? 403 : 200);
    }
    for (const answer of writes(board, id, "admin")) {
      expect((await answer).status).toBe(403);
    }
    expect(
      await refused(call("admin", "POST", `/boards/${board.id}/duplicate`, {})),
    ).toBe("403 forbidden");
    // The guest is in no place, the outsider in another workspace.
    for (const who of ["guest", "outsider", "instance"] as const) {
      for (const what of [...READS, `elements/${id}`]) {
        expect(
          await refused(call(who, "GET", `/boards/${board.id}/${what}`)),
        ).toBe("404 not_found");
      }
      for (const answer of [
        ...writes(board, id, who),
        call(who, "POST", `/boards/${board.id}/duplicate`, {}),
      ]) {
        expect(await refused(answer)).toBe("404 not_found");
      }
    }
    expect((await boardOf(board)).revision).toBe(1);
  });

  it("shows the page with the history to nobody without the right to it", async () => {
    const board = await create("Seite");
    const page = async (who: keyof typeof cookies) => {
      const path = `/workspaces/${ws.own}/projekte/${team.project}/boards/${board.id}/verlauf`;
      const response = await fetch(new URL(path, baseUrl), {
        headers: { Cookie: cookies[who] },
        redirect: "manual",
      });
      // A page that streams has answered 200 before it knows that there is nothing.
      return (await response.text()).includes("Jetziger Stand");
    };
    expect(await page("member")).toBe(true);
    expect(await page("admin")).toBe(false);
    expect(await page("outsider")).toBe(false);
    await ok(
      call("member", "DELETE", `/boards/${board.id}`, undefined, {
        "If-Match": "1",
      }),
    );
    expect(await page("member")).toBe(false);
  });

  it("tells nobody what is on a board in a personal area", async () => {
    const board = await create("Privat", `/personal-areas/${area}`);
    await drawn(board, { add: [{ type: "text", text: "Geheim" }] });
    for (const who of ["colleague", "owner", "admin"] as const) {
      for (const what of READS) {
        expect(
          await status(call(who, "GET", `/boards/${board.id}/${what}`)),
        ).toBe(404);
      }
    }
    expect(
      await refused(
        call("member", "POST", `/boards/${board.id}/duplicate`, {
          projectId: randomUUID(),
        }),
      ),
    ).toBe("404 not_found");
    const copy = await ok(
      call("member", "POST", `/boards/${board.id}/duplicate`, {
        name: "Offen",
        projectId: team.project,
      }),
      201,
    );
    expect(copy).toMatchObject({ name: "Offen", projectId: team.project });
    expect(await read(copy, "elements", "colleague")).toMatchObject({
      data: [{ text: "Geheim" }],
    });
  });

  it("is closed to the runtime role outside of the operations", async () => {
    const board = await create("Zeilen");
    await drawn(board, { add: [{ type: "rectangle" }] });
    const count = (table: string) =>
      `SELECT '${table} ' || count(*) FROM app.${table} WHERE board_id = '${board.id}';`;
    const tables = ["board_head", "board_state", "board_change"];
    const all = [...tables, "board_version", "board_version_actor"]
      .map(count)
      .join("\n");
    for (const table of tables) {
      expect(acting("admin", all)).toContain(`${table} 1`);
    }
    expect(acting("admin", all)).toContain("board_version 0");
    expect(acting("admin", all)).toContain("board_version_actor 0");
    for (const out of [acting("outsider", all), psqlSession("buketz_app", all)])
      expect(out).not.toMatch(/ [1-9]/);

    const add = (who: Name, by = who) =>
      acting(
        who,
        `INSERT INTO app.board_change (board_id, workspace_id, revision, yjs_update, elements, created_by)
           VALUES ('${board.id}', '${ws.own}', 2, '\\x0000', '{}', '${ids[by]}');`,
      );
    expect(add("admin")).toMatch(/ERROR/);
    expect(add("outsider")).toMatch(/ERROR/);
    expect(add("member", "colleague")).toMatch(/ERROR/);
    expect(add("member")).not.toMatch(/ERROR/);
    expect(
      acting(
        "admin",
        `SELECT app.save_board_version('${board.id}', 1, 1, '[]', 'requested', 'x');`,
      ),
    ).toMatch(/ERROR/);
  });

  it("only reads in an archived place, and nothing in the trash", async () => {
    const place = randomUUID();
    admin(`INSERT INTO app.project (id, workspace_id, name) VALUES ('${place}', '${ws.own}', 'Archiv');
INSERT INTO app.place_member (place_id, workspace_id, kind, user_id, role_id)
  VALUES ('${place}', '${ws.own}', 'project', '${ids.member}', ${role("project_manager")});`);
    const board = await create("Archiv", `/projects/${place}`);
    const { added } = await drawn(board, { add: [{ type: "rectangle" }] });
    const archive = (at: string) =>
      sql(`UPDATE app.project SET archived_at = ${at} WHERE id = '${place}'`);
    archive("now()");
    for (const what of READS) {
      expect(
        await status(call("member", "GET", `/boards/${board.id}/${what}`)),
        what,
      ).toBe(200);
    }
    for (const answer of [
      ...writes(board, added[0]!, "member"),
      call("member", "POST", `/boards/${board.id}/duplicate`, {}),
    ]) {
      expect(await refused(answer)).toBe("409 conflict");
    }
    archive("NULL");
    await ok(
      call("member", "DELETE", `/boards/${board.id}`, undefined, {
        "If-Match": "1",
      }),
    );
    for (const what of READS) {
      expect(
        await refused(call("member", "GET", `/boards/${board.id}/${what}`)),
      ).toBe("404 not_found");
    }
    expect(
      await refused(draw(board, { change: [{ id: added[0], x: 1 }] })),
    ).toBe("404 not_found");
  });
});

describe("what is stored", () => {
  it("has a limit of elements, below which one may always go", async () => {
    const board = await create("Voll");
    const elements = Array.from({ length: MAX_ELEMENTS }, (_, n) => ({
      id: `e${n}`,
      type: "rectangle",
      index: `d${String(n).padStart(4, "0")}`,
    }));
    seed(board, BoardDocument.create(elements).state());
    const add = [{ type: "rectangle" }];
    expect(await refused(draw(board, { add }))).toBe("413 board_too_large");
    const { removed } = await drawn(board, { remove: ["e0", "e1"] });
    expect(removed.sort()).toEqual(["e0", "e1"]);
    await ok(draw(board, { add }));
  });

  it("is never read as an empty board when it is damaged", async () => {
    const board = await create("Kaputt");
    const { added } = await drawn(board, { add: [{ type: "rectangle" }] });
    const answers = async () => {
      for (const what of ["elements", "content", "svg"]) {
        expect(
          await refused(call("admin", "GET", `/boards/${board.id}/${what}`)),
        ).toBe("500 board_damaged");
      }
      for (const answer of [
        draw(board, { add: [{ type: "line" }] }),
        replace(board, { type: "excalidraw", version: 2, elements: [] }, 1),
        call("member", "POST", `/boards/${board.id}/duplicate`, {}),
        call("member", "POST", `/boards/${board.id}/versions`, { name: "x" }),
      ]) {
        expect(await refused(answer)).toBe("500 board_damaged");
      }
    };
    const state = `UPDATE app.board_state SET state = '\\x0102' WHERE board_id = '${board.id}'`;
    sql(state);
    await answers();
    sql(state.replace("0102", "0000"));
    // A change is missing from the log.
    sql(`DELETE FROM app.board_change WHERE board_id = '${board.id}'`);
    await answers();
    expect(await read(board, "versions/1/elements")).toMatchObject({
      data: [{ id: added[0] }],
    });
  });

  it("runs nothing that somebody has drawn", async () => {
    const board = await create("Fremd");
    const evil = '</text><script>alert(1)</script><img src=x onerror="x">';
    const { added } = await drawn(board, {
      add: [
        { type: "text", text: evil, link: "javascript:alert(1)" },
        { type: "frame", name: evil, strokeColor: '"><script>' },
      ],
    });
    expect((await elementOf(board, added[0]!)).link).toBeNull();
    const file = await read<File>(board, "content");
    const link = " JavaScript:alert(1)";
    await ok(
      replace(
        board,
        { ...file, elements: file.elements.map((it) => ({ ...it, link })) },
        1,
      ),
    );
    expect(await read(board, "elements?fields=link")).toEqual({
      data: [{ link: null }, { link: null }],
      nextCursor: null,
    });
    for (const what of ["svg", "versions/1/svg"]) {
      const svg = await call("member", "GET", `/boards/${board.id}/${what}`);
      expect(svg.headers.get("x-content-type-options")).toBe("nosniff");
      expect(svg.headers.get("content-security-policy")).toMatch(
        /default-src 'none'.*sandbox/,
      );
      const body = await svg.text();
      expect(body).toContain("alert(1)");
      expect(body).not.toMatch(/<script|<img|javascript:/i);
    }
  });
});

describe("the versions", () => {
  const account = (n: Name) =>
    expect.objectContaining({
      type: "account",
      account: expect.objectContaining({ id: ids[n] }),
    });
  const agentOf = (n: Name) =>
    expect.objectContaining({
      type: "agent",
      account: expect.objectContaining({ id: ids[n] }),
    });

  it("hold the step of an agent for itself and come back as a difference", async () => {
    const board = await create("Verlauf");
    const path = `/boards/${board.id}`;
    const byHand = (body: object) =>
      ok<Written>(asPerson("member", "POST", `${path}/elements`, body));
    const { a } = (
      await byHand({
        add: [{ type: "rectangle", ref: "a", strokeColor: "#000" }],
      })
    ).refs;
    expect(await versionsOf(board)).toEqual([]);
    await drawn(
      board,
      { change: [{ id: a, strokeColor: "#f00" }] },
      "colleague",
    );
    expect(await versionsOf(board)).toEqual([
      {
        number: 1,
        boardName: "Verlauf",
        reason: "before_agent",
        name: null,
        revision: 1,
        actors: [account("member")],
      },
      {
        number: 2,
        boardName: "Verlauf",
        reason: "agent",
        name: null,
        revision: 2,
        actors: [agentOf("colleague")],
      },
    ]);
    expect(await read(board, "versions/compare?from=1&to=2")).toEqual({
      board: [],
      added: [],
      removed: [],
      changed: [{ id: a, type: "rectangle", fields: ["strokeColor"] }],
    });

    const { b } = (
      await byHand({ remove: [a], add: [{ type: "ellipse", ref: "b" }] })
    ).refs;
    await ok(
      asPerson("member", "PATCH", path, {
        version: 1,
        name: "Anders",
        background: "#ffc9c9",
        gridSize: 40,
      }),
    );
    const restore = (number: number, headers = {}) =>
      call(
        "colleague",
        "POST",
        `${path}/versions/${number}/restore`,
        {},
        headers,
      );
    // Seen before the shape was removed.
    expect(await errorOf(restore(1, at(2)))).toMatchObject({
      code: "element_conflict",
      elements: [{ id: a, field: null }],
    });
    expect(await ok(restore(2))).toEqual({
      revision: 4,
      version: 3,
      name: "Verlauf",
      added: [a],
      changed: [],
      removed: [b],
    });
    expect(await ok(call("member", "GET", path))).toMatchObject({
      name: "Verlauf",
      background: "#ffffff",
      gridSize: null,
    });
    expect(await elementOf(board, a!)).toMatchObject({ strokeColor: "#f00" });
    expect((await versionsOf(board)).slice(2)).toEqual([
      {
        number: 3,
        boardName: "Anders",
        reason: "before_restore",
        name: null,
        revision: 3,
        actors: [account("member")],
      },
      {
        number: 4,
        boardName: "Verlauf",
        reason: "agent",
        name: null,
        revision: 4,
        actors: [agentOf("colleague")],
      },
    ]);
    // What is there already is no change.
    expect(await ok(restore(2))).toMatchObject({ revision: 4, version: 3 });
    expect(await versionsOf(board)).toHaveLength(4);

    expect(await read(board, "versions/compare?from=2&to=3")).toEqual({
      board: ["name", "background", "gridSize"],
      added: [{ id: b, type: "ellipse" }],
      removed: [{ id: a, type: "rectangle" }],
      changed: [],
    });
    expect(await read(board, "versions/3/elements")).toMatchObject({
      data: [{ id: b, type: "ellipse" }],
    });
    expect(await read<File>(board, "versions/3/content")).toMatchObject({
      appState: { viewBackgroundColor: "#ffc9c9", gridSize: 40 },
      elements: [{ id: b }],
    });
    const svg = await call("member", "GET", `${path}/versions/3/svg`);
    expect(await svg.text()).toMatch(/#ffc9c9.*<ellipse/s);
    expect(
      await refused(call("member", "GET", `${path}/versions/9/content`)),
    ).toBe("404 not_found");
  });

  it("are saved on request and when the board rests", async () => {
    const board = await create("Ruht");
    const path = `/boards/${board.id}`;
    const add = [{ type: "rectangle" }];
    for (const who of ["member", "colleague"] as const) {
      await ok(asPerson(who, "POST", `${path}/elements`, { add }));
    }
    const count = () =>
      sql(
        `SELECT count(*) FROM app.board_version WHERE board_id = '${board.id}'`,
      );
    await runJob(board, "board_version", () => count() === "1");
    expect(await versionsOf(board)).toMatchObject([
      {
        reason: "automatic",
        revision: 2,
        actors: [account("member"), account("colleague")],
      },
    ]);
    const save = (name: string) =>
      asPerson("member", "POST", `${path}/versions`, { name });
    expect(await ok(save(" Abnahme "), 201)).toMatchObject({
      number: 2,
      reason: "requested",
      name: "Abnahme",
      actors: [],
    });
    expect(await refused(save(""))).toBe("400 invalid_request");

    // Another look alone is a change as well.
    await ok(
      asPerson("colleague", "PATCH", path, { version: 1, gridEnabled: true }),
    );
    await runJob(board, "board_version", () => count() === "3");
    expect((await versionsOf(board))[2]).toMatchObject({
      reason: "automatic",
      actors: [account("colleague")],
    });
  });

  it("outlast the log of the changes", async () => {
    const board = await create("Aufgeräumt");
    const { a } = (
      await drawn(board, { add: [{ type: "rectangle", ref: "a" }] })
    ).refs;
    const content = await overview(board);
    seedCheckpoint(board);
    sql(
      `UPDATE app.board_change SET created_at = now() - interval '2 days' WHERE board_id = '${board.id}'`,
    );
    sql("SELECT app.delete_covered_board_history(10000)");
    expect(
      sql(
        `SELECT (SELECT count(*) FROM app.board_change c WHERE c.board_id = h.board_id) || ' '
           || (SELECT string_agg(s.revision::text, ',') FROM app.board_state s WHERE s.board_id = h.board_id)
           FROM app.board_head h WHERE h.board_id = '${board.id}'`,
      ),
    ).toBe("0 1");
    expect(await overview(board)).toEqual(content);
    expect(await read(board, "versions/1/elements")).toMatchObject({
      data: [{ id: a }],
    });
    const drawing = { change: [{ id: a, opacity: 5 }] };
    expect(await refused(draw(board, drawing, "member", at(0)))).toBe(
      "409 revision_expired",
    );
    await ok(draw(board, drawing, "member", at(1)));
  });

  /** A checkpoint of revision 1, which holds only the one change. */
  function seedCheckpoint(board: Doc) {
    admin(`BEGIN;
INSERT INTO app.board_state (board_id, workspace_id, revision, generation, format, state)
  SELECT board_id, workspace_id, 1, 1, 1, yjs_update FROM app.board_change WHERE board_id = '${board.id}';
UPDATE app.board_head SET state_revision = 1, log_bytes = 0 WHERE board_id = '${board.id}';
COMMIT;`);
  }
});

it("tells the changes of the workspace once it rests a little", async () => {
  const board = await create("Gemeldet");
  const feed = `/workspaces/${ws.own}/changes`;
  const { nextCursor } = await ok<Overview>(call("colleague", "GET", feed));
  await drawn(board, { add: [{ type: "rectangle" }] });
  await drawn(board, { add: [{ type: "rectangle" }] });
  const told = async () =>
    (
      await ok<Overview>(
        call(
          "colleague",
          "GET",
          `${feed}?limit=100&after=${encodeURIComponent(nextCursor!)}`,
        ),
      )
    ).data.filter(({ id }) => id === board.id);
  expect(await told()).toEqual([]);
  await runJob(
    board,
    "board_content",
    () =>
      sql(
        `SELECT count(*) FROM app.job WHERE type = 'board_content' AND key = '${board.id}' AND status <> 'done'`,
      ) === "0",
  );
  expect(await told()).toEqual([
    expect.objectContaining({ type: "board", kind: "upsert", version: 1 }),
  ]);
});

it("writes a grown document anew, and changes go on", async () => {
  const board = await create("Gewachsen");
  const grown = BoardDocument.create([
    { id: "a", type: "rectangle", index: "a0", x: 0, y: 0 },
    { id: "b", type: "rectangle", index: "a1" },
  ]);
  for (let n = 1; n <= 10_000; n++) {
    grown.edit([{ id: "a", set: { x: n, y: n } }]);
  }
  seed(board, grown.state());
  await drawn(board, { change: [{ id: "a", opacity: 50 }] });
  const content = await overview(board);
  const own = `WHERE board_id = '${board.id}'`;
  sql(
    `UPDATE app.board_change SET created_at = now() - interval '2 hours' ${own}`,
  );
  const head = () =>
    sql(
      `SELECT h.revision || ' ' || h.generation || ' ' || (h.state_bytes < 1000)
         FROM app.board_head h ${own}`,
    );
  expect(head()).toBe("1 1 false");
  sql(
    `INSERT INTO app.job (type, key, payload) VALUES ('board_rewrite', '${board.id}',
       '{"boardId": "${board.id}", "accountId": "${ids.member}", "tokenId": null}')`,
  );
  await runJob(board, "board_rewrite", () => head() === "1 2 true");
  expect(await overview(board)).toEqual(content);

  // A revision from before counts as before.
  expect(
    await errorOf(
      draw(board, { change: [{ id: "a", opacity: 9 }] }, "member", at(0)),
    ),
  ).toMatchObject({ elements: [{ id: "a", field: "opacity" }] });
  await drawn(board, { change: [{ id: "b", opacity: 9 }] }, "colleague", at(0));
  expect(await elementOf(board, "a")).toMatchObject({ x: 10_000, opacity: 50 });
  expect(await elementOf(board, "b")).toMatchObject({ opacity: 9 });
  expect(head()).toBe("2 2 true");
});
