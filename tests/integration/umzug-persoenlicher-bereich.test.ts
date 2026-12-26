import { randomUUID } from "node:crypto";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { previewBoardMove } from "@/lib/boards";
import {
  copyFiles,
  discardCopies,
  prepareFilesCopy,
  previewFileMove,
} from "@/lib/files";
import { copyPages, preparePagesCopy, previewPageMove } from "@/lib/pages";
import { createApiTokenValue } from "@/lib/tokens/token";
import {
  acting,
  actor,
  admin,
  call,
  ids,
  newPage,
  ok,
  role,
  setRole,
  setUp,
  sql,
  tearDown,
  team,
  ws,
  type Doc,
  type Name,
} from "./persoenlicher-bereich-daten";
import { filesScanned } from "./stack";

// Into a personal area, and out of the one of somebody else, only whoever manages the place takes
// something. Everybody else copies it. For every kind of content, on every way to another place.
vi.mock("@/lib/db", async () => import("./psql-db"));

type Who = Name | { token: string };
type Target = Partial<
  Record<"projectId" | "teamspaceId" | "personalId" | "baseId", string>
>;
const PATHS = {
  projectId: "projects",
  teamspaceId: "teamspaces",
  personalId: "personal-areas",
  baseId: "bases",
};
const pathOf = (target: Target) => {
  const [[key, id]] = Object.entries(target) as [[keyof typeof PATHS, string]];
  return `/${PATHS[key]}/${id}`;
};
const idOf = (target: Target) => Object.values(target)[0]!;
const TEAMSPACE = { teamspaceId: team.teamspace };
const PROJECT = { projectId: team.project };
const TEAM_PLACES = [team.project, team.teamspace, team.base];

/** By whom: the area, and a project and a base in it. */
const own = {} as Record<
  "member" | "friend" | "colleague",
  { area: Target; project: Target; base: Target }
>;
let titles = 0;
const title = (what: string) => `${what} ${(titles += 1)}`;
const post = (who: Who, path: string, body: object) =>
  call(who, "POST", path, body);
const query = (target: Target) => new URLSearchParams(target).toString();

type Kind = {
  table: "page" | "board" | "file" | "file_folder";
  /** Where it can lie beside an area and a project. */
  base?: true;
  make: (who: Name, at: Target, name: string) => Promise<Doc>;
  /** Every way to another place, the previews first. */
  ways: Record<
    string,
    (it: string, target: Target, who: Who) => Promise<Response>
  >;
  move: (it: string, target: Target, who: Who) => Promise<Response>;
  copy: (it: string, target: Target, who: Who) => Promise<Response>;
  /** Of the runtime role itself, past every check of the app. */
  direct: (it: string, to: string) => string;
};
const versionOf = (table: string, id: string) =>
  Number(sql(`SELECT version FROM app.${table} WHERE id = '${id}'`));
/** Of a page or a board. */
const placing = (kind: "page" | "board") => {
  const at = (id: string) => `/${kind}s/${id}`;
  const put = (id: string, target: Target, who: Who) =>
    call(who, "PUT", `${at(id)}/place`, {
      version: versionOf(kind, id),
      ...target,
    });
  /** While it is in the trash. Afterwards it is back. */
  const inTrash =
    (work: (id: string, target: Target, who: Who) => Promise<Response>) =>
    async (id: string, target: Target, who: Who) => {
      await ok(
        call("member", "DELETE", at(id), undefined, {
          "If-Match": `"${versionOf(kind, id)}"`,
        }),
      );
      try {
        return await work(id, target, who);
      } finally {
        const version = versionOf(kind, id);
        await ok(post("member", `${at(id)}/restore`, { version }));
      }
    };
  return {
    put,
    ways: {
      preview: (id: string, target: Target, who: Who) =>
        call(who, "GET", `${at(id)}/place/preview?${query(target)}`),
      "preview of a restoration": inTrash((id, target, who) =>
        call(who, "GET", `${at(id)}/restore/preview?${query(target)}`),
      ),
      restoration: inTrash((id, target, who) =>
        call(who, "POST", `${at(id)}/restore`, {
          version: versionOf(kind, id),
          ...target,
        }),
      ),
      move: put,
    },
  };
};
const pages = placing("page");
const boards = placing("board");
const several = (it: string) => [
  { id: it, version: versionOf("page", it) },
  // One that lies in the same place, so both go or none.
  ...beside.map((id) => ({ id, version: versionOf("page", id) })),
];
/** More pages for the ways that take several. */
let beside: string[] = [];
const items = (key: "files" | "folders") => ({
  preview: (id: string, target: Target, who: Who) =>
    post(who, "/files/move/preview", { [key]: [id], ...target }),
  move: (id: string, target: Target, who: Who) =>
    post(who, "/files/move", { [key]: [id], ...target }),
});
const upload = (who: Name, at: Target, name: string, folder?: string) =>
  ok(
    call(
      who,
      "POST",
      `${pathOf(at)}/files?name=${encodeURIComponent(name)}${folder ? `&folder=${folder}` : ""}`,
      name,
    ),
    201,
  );
const trashed =
  (path: string) => async (id: string, target: Target, who: Who) => {
    await ok(post("member", "/files/delete", { files: [id] }));
    try {
      return await post(who, path, { files: [id], ...target });
    } finally {
      await ok(post("member", "/files/restore", { files: [id] }));
    }
  };
const kinds: Record<string, Kind> = {
  page: {
    table: "page",
    make: (who, at, name) =>
      ok(post(who, `${pathOf(at)}/pages`, newPage(name, "Text")), 201),
    ways: {
      ...pages.ways,
      "preview of several": (id, target, who) =>
        post(who, "/pages/move/preview", {
          pages: several(id).map((it) => it.id),
          ...target,
        }),
      "move of several": (id, target, who) =>
        post(who, "/pages/move", { pages: several(id), ...target }),
    },
    move: pages.put,
    copy: (id, target, who) =>
      post(who, "/pages/copy", { pages: [id], ...target }),
    direct: (id, to) =>
      `UPDATE page SET place_id = '${to}' WHERE id = '${id}';`,
  },
  board: {
    table: "board",
    make: (who, at, name) =>
      ok(post(who, `${pathOf(at)}/boards`, { name }), 201),
    ways: boards.ways,
    move: boards.put,
    copy: (id, target, who) => post(who, `/boards/${id}/duplicate`, target),
    direct: (id, to) =>
      `UPDATE board SET place_id = '${to}' WHERE id = '${id}';`,
  },
  file: {
    table: "file",
    base: true,
    make: async (who, at, name) => {
      const file = await upload(who, at, name);
      await filesScanned(ws.own);
      return file;
    },
    ways: {
      ...items("files"),
      "preview of a restoration": trashed("/files/restore/preview"),
      restoration: trashed("/files/restore"),
    },
    move: items("files").move,
    copy: (id, target, who) =>
      post(who, "/files/copy", { files: [id], ...target }),
    direct: (id, to) =>
      `SELECT app.move_files('{${id}}', '{}', '${to}', NULL);`,
  },
  folder: {
    table: "file_folder",
    base: true,
    make: async (who, at, name) => {
      const folder = await ok(
        post(who, `${pathOf(at)}/file-folders`, { name }),
        201,
      );
      await upload(who, at, `${name}.txt`, folder.id);
      await filesScanned(ws.own);
      return folder;
    },
    ways: items("folders"),
    move: items("folders").move,
    copy: (id, target, who) =>
      post(who, "/files/copy", { folders: [id], ...target }),
    direct: (id, to) =>
      `SELECT app.move_files('{}', '{${id}}', '${to}', NULL);`,
  },
};
const each = Object.entries(kinds);

const placeOf = (kind: Kind, id: string) =>
  sql(`SELECT place_id FROM app.${kind.table} WHERE id = '${id}'`);
/** How many of this name there are in the place. */
const named = (kind: Kind, name: string, at: Target) =>
  sql(
    `SELECT count(*) FROM app.${kind.table} WHERE place_id = '${idOf(at)}' AND ${kind.table === "page" ? "title" : "name"} = '${name}'`,
  );
async function answerOf(response: Promise<Response>) {
  const answer = await response;
  const text = await answer.text();
  const code = text.match(/"code":"([a-z_]+)"/)?.[1];
  return code ? `${answer.status} ${code}` : String(answer.status);
}
const invite = (who: Name, to: Target, key = "project_editor") => {
  const kind = { projectId: "project", personalId: "personal", baseId: "base" }[
    Object.keys(to)[0] as "projectId"
  ];
  admin(`INSERT INTO app.place_member (place_id, workspace_id, kind, user_id, role_id)
  VALUES ('${idOf(to)}', '${ws.own}', '${kind}', '${ids[who]}', ${role(key)});`);
};
/** A token of the account that reaches less than it. */
function tokenOf(who: Name, columns: string, values: string) {
  const value = createApiTokenValue();
  admin(`INSERT INTO app.api_token (user_id, name, token_hash, prefix, ${columns})
    VALUES ('${ids[who]}', 'eng', '${value.hash}', '${value.displayPrefix}', ${values});`);
  return { token: value.token };
}

beforeAll(async () => {
  setUp();
  // The friend manages the places of the team with the owner, the member and the colleague edit there.
  admin(`INSERT INTO app.place_member (place_id, workspace_id, kind, user_id, role_id)
  SELECT p.id, p.workspace_id, p.kind, m.id::uuid, ${role("project_manager")}
    FROM app.place p, (VALUES ('${ids.friend}'), ('${ids.owner}')) m (id)
   WHERE p.id IN (${TEAM_PLACES.map((id) => `'${id}'`).join(",")});`);
  for (const who of ["member", "friend", "colleague"] as const) {
    const { id } = await ok(
      call(who, "PUT", `/workspaces/${ws.own}/personal-area`),
    );
    const make = async (what: "projects" | "bases") =>
      (
        await ok(
          post(who, `/workspaces/${ws.own}/${what}`, {
            name: "Eigenes",
            personal: true,
          }),
          201,
        )
      ).id;
    own[who] = {
      area: { personalId: id },
      project: { projectId: await make("projects") },
      base: { baseId: await make("bases") },
    };
  }
  // Both edit in the area of the member.
  for (const who of ["friend", "colleague"] as const) {
    for (const place of Object.values(own.member)) invite(who, place);
  }
}, 120_000);
afterAll(tearDown);
beforeEach(() => {
  beside = [];
});

const placesOf = (kind: Kind, who: keyof typeof own) => [
  own[who].area,
  own[who].project,
  ...(kind.base ? [own[who].base] : []),
];
/** No way leads there, neither by the API nor in the database. */
async function expectStays(kind: Kind, id: string, target: Target, who: Name) {
  const before = placeOf(kind, id);
  for (const [way, go] of Object.entries(kind.ways)) {
    expect(await answerOf(go(id, target, who)), way).toBe("403 copy_only");
    expect(placeOf(kind, id), way).toBe(before);
  }
  expect(acting(who, kind.direct(id, idOf(target)))).toContain(
    "only who manages the place takes this",
  );
}

describe.each(each)("a %s", (what, kind) => {
  const at = kind.table === "page" ? TEAMSPACE : PROJECT;

  it("goes from the team into an own area only for whoever manages its place", async () => {
    const name = title(what);
    const { id } = await kind.make("member", at, name);
    if (what === "page") {
      beside = [(await kind.make("member", at, title(what))).id];
    }
    for (const target of placesOf(kind, "member")) {
      await expectStays(kind, id, target, "member");
      await ok(kind.copy(id, target, "member"), 201);
      expect(named(kind, name, target)).toBe("1");
      expect(placeOf(kind, id)).toBe(idOf(at));
    }
    beside = [];
    // Managing the place is enough, also into the area of somebody else.
    for (const target of [...placesOf(kind, "friend"), own.member.area]) {
      const own_ = await kind.make("friend", at, title(what));
      await ok(kind.move(own_.id, target, "friend"));
      expect(placeOf(kind, own_.id)).toBe(idOf(target));
    }
    await ok(kind.move(id, own.friend.area, "friend"));
    // Who has the area manages it.
    await ok(kind.move(id, own.friend.project, "friend"));
    await ok(kind.move(id, at, "friend"));
    expect(placeOf(kind, id)).toBe(idOf(at));
  }, 180_000);

  it("leaves the area of somebody else only through them", async () => {
    for (const from of placesOf(kind, "member")) {
      const name = title(what);
      const { id } = await kind.make("member", from, name);
      if (what === "page") {
        beside = [(await kind.make("member", from, title(what))).id];
      }
      for (const target of [at, own.colleague.area]) {
        await expectStays(kind, id, target, "colleague");
        await ok(kind.copy(id, target, "colleague"), 201);
        expect(named(kind, name, target)).toBe("1");
      }
      beside = [];
      expect(placeOf(kind, id)).toBe(idOf(from));
      await ok(kind.move(id, at, "member"));
      expect(placeOf(kind, id)).toBe(idOf(at));
    }
  }, 180_000);

  it("moves on as before inside of an area and between places of the team", async () => {
    const inside = await kind.make("member", own.member.area, title(what));
    await ok(kind.move(inside.id, own.member.project, "colleague"));
    const outside = await kind.make("member", PROJECT, title(what));
    await ok(kind.move(outside.id, TEAMSPACE, "colleague"));
  });

  it("tells nobody else anything", async () => {
    const { id } = await kind.make("member", at, title(what));
    const mine = await kind.make("member", own.member.area, title(what));
    // Accounts that are not in the place, of no workspace and of another one.
    for (const who of ["guest", "instance", "outsider"] as const) {
      for (const send of [kind.ways.preview!, kind.move, kind.copy]) {
        expect(await answerOf(send(id, own.member.area, who)), who).toBe(
          "404 not_found",
        );
        expect(await answerOf(send(mine.id, at, who)), who).toBe(
          "404 not_found",
        );
      }
    }
    expect(placeOf(kind, id)).toBe(idOf(at));
    expect(placeOf(kind, mine.id)).toBe(idOf(own.member.area));
    // The admin sees what the team has, but neither this area nor what is in it.
    for (const target of [own.member.area, { personalId: randomUUID() }]) {
      expect(await answerOf(kind.copy(id, target, "admin"))).toBe(
        "404 not_found",
      );
    }
    expect(await answerOf(kind.copy(mine.id, at, "admin"))).toBe(
      "404 not_found",
    );
    // Whoever only reads in the target copies nothing into it.
    expect(await answerOf(kind.copy(id, at, "admin"))).toBe("403 forbidden");
  }, 180_000);

  it("keeps a token to its places, and to reading", async () => {
    const { id } = await kind.make("friend", at, title(what));
    const target = own.friend.area;
    const bound = tokenOf(
      "friend",
      "workspace_ids, project_ids",
      `'{}', ARRAY['${team.project}', '${team.teamspace}']::uuid[]`,
    );
    const team_ = tokenOf("friend", "excludes_personal", "true");
    for (const token of [bound, team_]) {
      expect(await answerOf(kind.move(id, target, token))).toBe(
        "404 not_found",
      );
      expect(await answerOf(kind.copy(id, target, token))).toBe(
        "404 not_found",
      );
    }
    const reading = tokenOf("friend", "read_only", "true");
    for (const send of [kind.move, kind.copy]) {
      expect(await answerOf(send(id, target, reading))).toMatch(/^403 /);
    }
    expect(placeOf(kind, id)).toBe(idOf(at));
    await ok(kind.move(id, target, tokenOf("friend", "read_only", "false")));
  });

  it("stays when the right ends after the preview", async () => {
    const { id } = await kind.make("friend", at, title(what));
    const target = own.friend.area;
    await ok(kind.ways.preview!(id, target, "friend"));
    setRole("friend", "project_editor", idOf(at));
    try {
      expect(await answerOf(kind.move(id, target, "friend"))).toBe(
        "403 copy_only",
      );
      expect(placeOf(kind, id)).toBe(idOf(at));
      await ok(kind.copy(id, target, "friend"), 201);
    } finally {
      setRole("friend", "project_manager", idOf(at));
    }
    await ok(kind.move(id, target, "friend"));
  });
});

describe("the refusal", () => {
  it("names who would see the copy and does not see the original", async () => {
    invite("guest", own.member.area, "project_viewer");
    const into = {
      kind: "personal" as const,
      id: idOf(own.member.area),
    };
    const at = { page: TEAMSPACE, board: PROJECT, file: PROJECT };
    const made = async (what: keyof typeof at) =>
      (await kinds[what]!.make("member", at[what], title(what))).id;
    const answers = [
      await previewPageMove(actor("member"), await made("page"), into),
      await previewBoardMove(actor("member"), await made("board"), into),
      await previewFileMove(actor("member"), {
        files: [await made("file")],
        folders: [],
        target: { ...into, folderId: null },
      }),
    ];
    for (const answer of answers) {
      expect(answer).toMatchObject({ status: "copy_only" });
      expect(
        "newReaders" in answer && answer.newReaders.map(({ id }) => id),
      ).toEqual([ids.guest]);
    }
    admin(
      `DELETE FROM app.place_member WHERE place_id = '${into.id}' AND user_id = '${ids.guest}';`,
    );
  });
});

describe("a copied page", () => {
  const count = (id: string) =>
    Number(sql(`SELECT count(*) FROM app.page WHERE place_id = '${id}'`));
  const contentOf = async (id: string, who: Name) =>
    (await call(who, "GET", `/pages/${id}/content`)).text();

  it("brings its subpages and files, and leaves the originals alone", async () => {
    const shared = await kinds.file!.make("member", TEAMSPACE, "geteilt.txt");
    const embedded = `::file[x]{file="${shared.id}"}`;
    const links = `:ref[x]{task="${team.task}"} :mention[?]{account="${ids.admin}"}`;
    const top = await ok(
      post(
        "member",
        `${pathOf(TEAMSPACE)}/pages`,
        newPage("Oben", `Wissen ${links}\n\n${embedded}`),
      ),
      201,
    );
    const below = await ok(
      post("member", `${pathOf(TEAMSPACE)}/pages`, {
        ...newPage("Unten", embedded),
        parentId: top.id,
      }),
      201,
    );
    const rows = () =>
      sql(
        `SELECT string_agg(concat_ws('|', id, version, place_id, parent_id), ',' ORDER BY id) FROM app.page WHERE id IN ('${top.id}', '${below.id}')`,
      );
    const before = rows();
    const target = own.member.area;
    const answer = await ok<{
      pages: { source: string; id: string }[];
      total: number;
      files: number;
    }>(
      post("member", "/pages/copy", {
        pages: [below.id, top.id],
        ...target,
      }),
      201,
    );
    expect(answer).toMatchObject({
      pages: [{ source: top.id }],
      total: 2,
      files: 1,
    });
    const { id } = answer.pages[0]!;
    const copied = sql(
      `SELECT id FROM app.file WHERE personal_id = '${idOf(target)}' AND name = 'geteilt.txt'`,
    );
    const text = await contentOf(id, "member");
    expect(text).toContain("Wissen");
    expect(text).toContain(copied);
    expect(text).toContain(team.task);
    // Whoever does not see the area is only named there.
    expect(text).not.toContain(ids.admin);
    expect(text).toContain("Konto admin");
    const child = sql(
      `SELECT id FROM app.page WHERE parent_id = '${id}' AND title = 'Unten'`,
    );
    expect(await contentOf(child, "member")).toContain(copied);

    expect(rows()).toBe(before);
    expect(await contentOf(top.id, "colleague")).toContain(shared.id);
    expect(placeOf(kinds.file!, shared.id)).toBe(team.teamspace);
    for (const path of [`/pages/${id}`, `/files/${copied}`]) {
      expect(await answerOf(call("admin", "GET", path))).toBe("404 not_found");
    }
  }, 120_000);

  it("is not made when the right ends while it is prepared", async () => {
    const { id } = await kinds.page!.make("friend", TEAMSPACE, "Geheim");
    const target = {
      kind: "project" as const,
      id: idOf(own.member.project),
    };
    const before = count(target.id);
    const prepared = await preparePagesCopy(actor("friend"), [id], target);
    if (prepared.status !== "prepared") throw new Error(prepared.status);
    const leave = (place: string) =>
      admin(
        `DELETE FROM app.place_member WHERE place_id = '${place}' AND user_id = '${ids.friend}';`,
      );
    leave(target.id);
    expect(await copyPages(actor("friend"), prepared)).toEqual({
      status: "place_not_found",
    });
    invite("friend", { projectId: target.id }, "project_viewer");
    expect(await copyPages(actor("friend"), prepared)).toEqual({
      status: "place_forbidden",
    });
    leave(target.id);
    invite("friend", { projectId: target.id });
    leave(team.teamspace);
    expect(await copyPages(actor("friend"), prepared)).toEqual({
      status: "not_found",
    });
    await discardCopies(actor("friend"), prepared.files);
    expect(count(target.id)).toBe(before);
    admin(`INSERT INTO app.place_member (place_id, workspace_id, kind, user_id, role_id)
  VALUES ('${team.teamspace}', '${ws.own}', 'teamspace', '${ids.friend}', ${role("project_manager")});`);
  });
});

describe("copied files", () => {
  it("keep their folders, also below a folder of the target", async () => {
    const root = await kinds.folder!.make("member", PROJECT, "Wurzel");
    const inner = await ok(
      post("member", `${pathOf(PROJECT)}/file-folders`, {
        name: "Innen",
        parentId: root.id,
      }),
      201,
    );
    await upload("member", PROJECT, "tief.txt", inner.id);
    await filesScanned(ws.own);
    const target = own.member.base;
    const into = await ok(
      post("member", `${pathOf(target)}/file-folders`, { name: "Ziel" }),
      201,
    );
    expect(
      await ok(
        post("member", "/files/copy", {
          folders: [root.id, inner.id],
          ...target,
          folderId: into.id,
        }),
        201,
      ),
    ).toEqual({ files: 2, folders: 2, skipped: 0 });
    const [tree, files] = ["file_folder", "file"].map((table) =>
      sql(`SELECT string_agg(concat_ws('<', x.name, f.name, g.name), ',' ORDER BY x.name COLLATE "C")
  FROM app.${table} x LEFT JOIN app.file_folder f ON f.id = x.${table === "file" ? "folder_id" : "parent_id"}
  LEFT JOIN app.file_folder g ON g.id = f.parent_id
 WHERE x.place_id = '${idOf(target)}' AND x.name IN ('Wurzel', 'Innen', 'Wurzel.txt', 'tief.txt')`),
    );
    expect(tree).toBe("Innen<Wurzel<Ziel,Wurzel<Ziel");
    expect(files).toBe("Wurzel.txt<Wurzel<Ziel,tief.txt<Innen<Wurzel");
  });

  it("are not made when the right ends while they are prepared", async () => {
    // Without a file, whose content this process could not copy.
    const { id } = await ok(
      post("colleague", `${pathOf(PROJECT)}/file-folders`, { name: "Geheim" }),
      201,
    );
    const place = idOf(own.member.project);
    const prepared = await prepareFilesCopy(actor("colleague"), {
      files: [],
      folders: [id],
      target: { kind: "project", id: place, folderId: null },
    });
    if (prepared.status !== "prepared") throw new Error(prepared.status);
    admin(
      `DELETE FROM app.place_member WHERE place_id = '${place}' AND user_id = '${ids.colleague}';`,
    );
    expect(await copyFiles(actor("colleague"), prepared)).toEqual({
      status: "place_not_found",
    });
    expect(named(kinds.folder!, "Geheim", own.member.project)).toBe("0");
    invite("colleague", own.member.project);
  });
});
