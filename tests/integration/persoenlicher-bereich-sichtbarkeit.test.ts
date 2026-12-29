import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { endpoints } from "@/lib/api/endpoints";
import { findPeople } from "@/lib/people";
import { addPersonalMember, removePersonalMember } from "@/lib/personal";
import {
  getSearchChoices,
  listRestoreTargets,
  search,
  type SearchFilter,
} from "@/lib/search";
import { listChanges } from "@/lib/sync";
import { createApiTokenValue } from "@/lib/tokens/token";
import { changeCursorAt } from "./change-cursor";
import {
  acting,
  actor,
  admin,
  call,
  ids,
  newPage,
  ok,
  pageRows,
  roleId,
  setUp,
  sql,
  status,
  tearDown,
  team,
  throughTrash,
  ws,
  type Doc,
  type Name,
} from "./persoenlicher-bereich-daten";
import { filesScanned } from "./stack";

// Nobody but its owner and the invited learns of a personal area: neither what is in it, nor how
// much, nor that it exists. The operations run against the runtime role through psql-db.ts, the rest
// over the API.
vi.mock("@/lib/db", async () => import("./psql-db"));

const MARK = "Xylophonsonate";
/** Everybody who must not notice anything. The guest is in no place. */
const others = [
  "owner",
  "admin",
  "instance",
  "colleague",
  "guest",
  "outsider",
] as const satisfies readonly Name[];
/** In the workspace. */
const inside = ["owner", "admin", "colleague", "guest"] as const;

let area = "";
let page: Doc;
let file: Doc;
let folder: Doc;
let filed: Doc; // in the folder
let trashedFile: Doc;
let purgedFile: Doc;
const linking = randomUUID(); // a page that links to what the team has
const trashed = randomUUID();
const purged = randomUUID();

const known = {
  workspaceId: ws.own,
  projectId: team.project,
  teamspaceId: team.teamspace,
  baseId: team.base,
  pageId: team.page,
  taskId: team.task,
  fileId: team.file,
};
/** Every address that can be read, with the ids filled in; those with another parameter are left out. */
const readable = (values: Record<string, string>, only?: string) =>
  endpoints
    .filter(
      ({ method, path, responses }) =>
        method === "GET" &&
        responses[200] !== "events" &&
        (!only || path.includes(`{${only}}`)),
    )
    .map(({ path }) =>
      path
        .replace(/^\/api\/v1/, "")
        .replace(/\{(\w+)\}/g, (all, name: string) => values[name] ?? all),
    )
    .filter((path) => !path.includes("{"));

async function answer(who: Name, path: string): Promise<string> {
  const response = await call(who, "GET", path);
  const text = await response.text();
  // A cursor of the changes is another one each time, and the end in the trash counts from now.
  const varying = /\/changes(\?|$)/.test(path)
    ? /"nextCursor":"[^"]*"/
    : path.endsWith("/deletion-preview")
      ? /"restorableUntil":"[^"]*"/
      : null;
  return `${path} ${response.status} ${varying ? text.replace(varying, "") : text}`;
}
const forgetRequests = () =>
  admin(`DELETE FROM app.auth_rate_limit WHERE split_part(key, '|', 1) IN
  (SELECT id::text FROM app.api_token WHERE user_id IN (${Object.values(ids)
    .map((id) => `'${id}'`)
    .join(",")}) UNION SELECT unnest(ARRAY[${Object.values(ids)
    .map((id) => `'${id}'`)
    .join(",")}]));`);

const start = {} as Record<(typeof others)[number], string>;
const read = async (who: (typeof others)[number]) => {
  const answers: string[] = [];
  for (const path of [
    // An export names the time it was made.
    ...readable(known).filter((path) => !path.includes("/export")),
    `/search?q=${MARK}`,
    "/search?q=Bereich",
    "/search?deleted=true",
    ...(start[who]
      ? [`/workspaces/${ws.own}/changes?after=${start[who]}`]
      : []),
  ]) {
    answers.push(await answer(who, path));
  }
  return answers;
};
const everything = async () => {
  forgetRequests();
  return Object.fromEntries(
    await Promise.all(others.map(async (n) => [n, await read(n)] as const)),
  );
};

let before: Awaited<ReturnType<typeof everything>>;

beforeAll(async () => {
  setUp();
  // The first reading may make something, such as the settings of an account.
  await everything();
  for (const n of inside) {
    const { nextCursor } = await ok<{ nextCursor: string }>(
      call(n, "GET", `/workspaces/${ws.own}/changes`),
    );
    start[n] = nextCursor;
  }
  before = await everything();

  area = (
    await ok(call("member", "PUT", `/workspaces/${ws.own}/personal-area`))
  ).id;
  const pages = `/personal-areas/${area}/pages`;
  page = await ok(
    call("member", "POST", pages, newPage(MARK, `${MARK} im Text`)),
    201,
  );
  folder = await ok(
    call("member", "POST", `/personal-areas/${area}/file-folders`, {
      name: MARK,
    }),
    201,
  );
  const upload = (name: string, query = "") =>
    ok(
      call(
        "member",
        "POST",
        `/personal-areas/${area}/files?name=${MARK}${name}.txt${query}`,
        MARK,
      ),
      201,
    );
  file = await upload("");
  filed = await upload("innen", `&folder=${folder.id}`);
  trashedFile = await upload("weg", `&folder=${folder.id}`);
  purgedFile = await upload("fort");
  await filesScanned(ws.own);
  await ok(
    call("member", "POST", "/files/delete", {
      files: [trashedFile.id, purgedFile.id],
    }),
  );
  admin(`DELETE FROM app.file WHERE id = '${purgedFile.id}';`);
  admin(
    pageRows(
      ws.own,
      [linking, trashed, purged].map((id) => ({
        id,
        place: area,
        title: `${MARK} ${id}`,
      })),
    ),
  );
  // Links to what the team has, by hand, in the text and as a file it shows.
  for (const [kind, id] of [
    ["page", team.page],
    ["task", team.task],
  ]) {
    await ok(call("member", "PUT", `/pages/${linking}/links/${kind}/${id}`));
  }
  admin(`INSERT INTO app.page_reference (page_id, workspace_id, block_id, target_project_id) VALUES ('${linking}', '${ws.own}', 'b', '${team.project}');
INSERT INTO app.page_file_usage (page_id, workspace_id, block_id, file_id) VALUES ('${linking}', '${ws.own}', 'f', '${team.file}');`);
  for (const id of [trashed, purged]) {
    await ok(
      call("member", "DELETE", `/pages/${id}`, undefined, { "If-Match": "1" }),
    );
  }
  admin(`DELETE FROM app.page WHERE id = '${purged}';`);
  expect(
    await addPersonalMember(actor("member"), area, {
      userId: ids.friend,
      roleId: roleId("project_editor"),
    }),
  ).toEqual({ status: "added" });
}, 180_000);

afterAll(tearDown);

describe("for everybody who is not invited", () => {
  it("every answer is byte for byte the one from before", async () => {
    // Not empty: the owner has seen the team places all along.
    expect(before.owner!.join("\n")).toContain("Teamseite");
    const after = await everything();
    for (const n of others) expect(after[n], n).toEqual(before[n]);
  }, 180_000);

  it("the cursor of the changes tells nothing of what is hidden", async () => {
    const after = await ok<{ data: unknown[]; hasMore: boolean }>(
      call(
        "owner",
        "GET",
        `/workspaces/${ws.own}/changes?after=${start.owner}`,
      ),
    );
    expect(after).toMatchObject({ data: [], hasMore: false });
    const text = Buffer.from(start.owner, "base64url").toString("latin1");
    expect(text).not.toContain(ws.own);
    expect(text).not.toContain("seq");
  });

  it("whatever is in it answers like what never was", async () => {
    forgetRequests();
    const invented = randomUUID();
    const same = async (
      n: Name,
      method: string,
      path: string,
      id: string,
      body: object | undefined = method === "GET" || method === "DELETE"
        ? undefined
        : BODIES[path],
    ) => {
      const ask = async (value: string) => {
        const response = await call(
          n,
          method,
          path.replace("?id?", value),
          body && JSON.parse(JSON.stringify(body).replaceAll("?id?", value)),
          method === "GET" ? {} : { "If-Match": "1" },
        );
        return `${response.status} ${(await response.text()).replaceAll(value, "?id?")}`;
      };
      const answer = await ask(id);
      expect(answer, `${n} ${method} ${path}`).toBe(await ask(invented));
      expect(answer, `${n} ${method} ${path}`).toMatch(/^4/);
    };
    const reads: [string, string][] = [
      ...readable({ personalId: "?id?" }, "personalId").map(
        (path): [string, string] => [path, area],
      ),
      ...readable({ pageId: "?id?", number: "1" }, "pageId").flatMap(
        (path): [string, string][] => [
          [path, page.id],
          [path, trashed],
          [path, purged],
        ],
      ),
      ...readable({ fileId: "?id?", number: "1" }, "fileId").flatMap(
        (path): [string, string][] =>
          [file, trashedFile, purgedFile].map(({ id }) => [path, id]),
      ),
      ...readable({ folderId: "?id?" }, "folderId").map(
        (path): [string, string] => [path, folder.id],
      ),
      [`/workspaces/${ws.own}/file-entries?folder=?id?`, folder.id],
    ];
    const BODIES: Record<string, object> = {
      "/pages/?id?": { title: "X" },
      "/pages/?id?/place": { teamspaceId: team.teamspace },
      "/pages/?id?/restore": {},
      "/personal-areas/?id?/pages": newPage("X"),
      [`/pages/${team.page}/place`]: {},
    };
    const toTeam = { teamspaceId: team.teamspace };
    const teamFile = { files: [team.file] };
    const moves: [string, object][] = [
      [file.id, { files: ["?id?"], ...toTeam }],
      [folder.id, { folders: ["?id?"], ...toTeam }],
      [area, { ...teamFile, personalId: "?id?" }],
      [folder.id, { ...teamFile, ...toTeam, folderId: "?id?" }],
      [area, { ...teamFile, ...toTeam, from: { personalId: "?id?" } }],
    ];
    const writes: [string, string, string, object?][] = [
      ...moves.flatMap(([id, body]): [string, string, string, object][] => [
        ["POST", "/files/move/preview", id, body],
        ["POST", "/files/move", id, body],
      ]),
      ...["", "/preview"].flatMap((end): [string, string, string, object][] => [
        ["POST", `/files/delete${end}`, file.id, { files: ["?id?"] }],
        ["POST", `/files/restore${end}`, trashedFile.id, { files: ["?id?"] }],
      ]),
      ["PATCH", "/files/?id?", file.id, { name: "X", currentName: "X" }],
      ["PATCH", "/file-folders/?id?", folder.id, { name: "X" }],
      ["DELETE", "/file-folders/?id?", folder.id],
      ["POST", "/personal-areas/?id?/file-folders", area, { name: "X" }],
      [
        "POST",
        `/teamspaces/${team.teamspace}/file-folders`,
        folder.id,
        { name: "X", parentId: "?id?" },
      ],
      ["PATCH", "/pages/?id?", page.id],
      ["DELETE", "/pages/?id?", page.id],
      ["PUT", "/pages/?id?/place", page.id],
      ["POST", "/pages/?id?/restore", trashed],
      ["POST", "/personal-areas/?id?/pages", area],
      ["PUT", `/pages/${team.page}/links/page/?id?`, page.id],
    ];
    await Promise.all(
      others.map(async (n) => {
        for (const [path, id] of reads) await same(n, "GET", path, id);
        for (const [method, path, id, body] of writes)
          await same(n, method, path, id, body);
      }),
    );
    // As the target of what the colleague may move.
    const previews = await Promise.all(
      [area, invented].map(async (personalId) =>
        (
          await call(
            "colleague",
            "GET",
            `/pages/${team.page}/place/preview?personalId=${personalId}`,
          )
        ).text(),
      ),
    );
    expect(previews[0]).toBe(previews[1]);
    expect(previews[0]).toContain("not_found");
    // As a filter it finds nothing, like every other id.
    const filtered = (place: string) =>
      ok<object>(
        call(
          "owner",
          "GET",
          `/workspaces/${ws.own}/file-entries?place=${place}`,
        ),
      );
    expect(await filtered(area)).toEqual({ data: [], nextCursor: null });
    expect(await filtered(invented)).toEqual({ data: [], nextCursor: null });
  }, 180_000);

  it("the search finds and offers nothing of it", async () => {
    for (const n of others) {
      const find = (text: string, filter: SearchFilter) =>
        search(actor(n), {
          text,
          filter,
          limit: 10,
          after: null,
          counts: true,
        });
      expect((await find(MARK, {})).items, n).toEqual([]);
      const inPlace = (place: string) => find("", { place: [place] });
      expect(await inPlace(area), n).toEqual(await inPlace(randomUUID()));
      const choices = JSON.stringify(await getSearchChoices(actor(n)));
      expect(choices, n).not.toContain(area);
      expect(choices, n).not.toContain("Persönlicher Bereich");
      expect(
        (await listRestoreTargets(actor(n), ws.own)).map(({ kind }) => kind),
        n,
      ).not.toContain("personal");
    }
  });

  it("the database shows no row of it", () => {
    const rows = [
      `app.personal WHERE workspace_id = '${ws.own}'`,
      `app.place WHERE kind = 'personal'`,
      `app.place_member WHERE place_id = '${area}'`,
      `app.page WHERE place_id = '${area}'`,
      `app.page_version WHERE page_id IN ('${page.id}', '${linking}', '${trashed}')`,
      `app.page_content WHERE page_id IN ('${page.id}', '${linking}')`,
      `app.page_reference WHERE page_id = '${linking}'`,
      `app.page_file_usage WHERE page_id = '${linking}'`,
      `app.object_link WHERE source_page_id = '${linking}'`,
      `app.file WHERE id = '${file.id}'`,
      `app.file_version WHERE file_id = '${file.id}'`,
      `app.file_folder WHERE place_id = '${area}'`,
      `app.file WHERE folder_id = '${folder.id}'`,
      `app.search_trash_entry WHERE object_id = '${trashedFile.id}'`,
      `app.purged WHERE id = '${purgedFile.id}'`,
      `app.change WHERE project_id = '${area}'`,
      `app.search_entry WHERE object_id IN ('${area}', '${page.id}', '${file.id}')`,
      `app.search_trash_entry WHERE object_id = '${trashed}'`,
      `app.purged WHERE id = '${purged}'`,
    ];
    const seen = (n: Name) =>
      acting(
        n,
        rows.map((from) => `SELECT EXISTS (SELECT 1 FROM ${from});`).join("\n"),
      ).split("\n");
    for (const n of others) expect(seen(n), n).toEqual(rows.map(() => "f"));
    // The question is the right one: whoever has it sees all of them.
    expect(seen("member")).toEqual(rows.map(() => "t"));
    for (const n of others) {
      expect(
        acting(
          n,
          `SELECT app.has_place_permission('${area}', 'project.view'), app.personal_name('${area}') IS NULL,
       app.count_hidden_links('page', '${team.page}'), app.count_hidden_links('task', '${team.task}'),
       app.count_hidden_links('project', '${team.project}'), app.count_hidden_file_usages('${team.file}');`,
        ),
        n,
      ).toBe("f|t|0|0|0|0");
    }
  });

  it("nothing reaches the changes of the workspace", async () => {
    for (const n of inside) {
      const changes = await listChanges(actor(n), ws.own, {
        after: 0,
        limit: 1000,
      });
      const text = JSON.stringify(changes);
      for (const id of [
        ...[area, page.id, file.id, linking, trashed, purged],
        ...[folder.id, filed.id, trashedFile.id, purgedFile.id],
      ]) {
        expect(text, n).not.toContain(id);
      }
    }
    const own = await listChanges(actor("member"), ws.own, {
      after: 0,
      limit: 1000,
    });
    expect(own).toMatchObject({
      items: expect.arrayContaining([
        expect.objectContaining({
          type: "page",
          id: page.id,
          projectId: null,
          personalId: area,
        }),
        expect.objectContaining({
          type: "file_folder",
          id: folder.id,
          projectId: null,
          personalId: area,
        }),
      ]),
    });
  });

  it("a shorter trash is not counted", () => {
    const counted = () =>
      sql(
        `SELECT app.unconfirmed_trash_loss('${ws.own}', 1, '"unlimited"', true, NULL)`,
      );
    admin(`UPDATE app.page SET deleted_at = now() - interval '5 days' WHERE id = '${trashed}';
UPDATE app.file SET deleted_at = now() - interval '5 days' WHERE id = '${trashedFile.id}';`);
    expect(counted()).toBe("0");
    const shared = randomUUID();
    admin(`${pageRows(ws.own, [{ id: shared, place: team.teamspace, title: "Weg" }])}
UPDATE app.page SET deleted_at = now() - interval '5 days' WHERE id = '${shared}';`);
    expect(counted()).toBe("1");
    admin(`DELETE FROM app.page WHERE id = '${shared}';`);
  });

  it("losing its owner is not refused because of it", () => {
    const last = (n: Name) => sql(`SELECT app.last_holder_of('${ids[n]}')`);
    expect(last("member")).toBe(last("colleague"));
  });
});

describe("a guest who is invited", () => {
  it("learns the name of the owner, but not of the other people of the workspace", async () => {
    expect(
      await addPersonalMember(actor("member"), area, {
        userId: ids.guest,
        roleId: roleId("project_viewer"),
      }),
    ).toEqual({ status: "added" });
    const choices = await getSearchChoices(actor("guest"));
    expect(choices.places.map(({ id, name }) => [id, name])).toEqual([
      [area, "Persönlicher Bereich von Konto member"],
    ]);
    const people = await findPeople(
      actor("guest"),
      { kind: "search_filter" },
      { limit: 100 },
    );
    expect(people!.items.map(({ id }) => id).sort()).toEqual(
      [ids.member, ids.friend, ids.guest].sort(),
    );
    const hits = await ok<{
      data: { kind: string; place: { kind: string; name: string } }[];
    }>(call("guest", "GET", `/search?q=${MARK}&kind=page`));
    expect(hits.data[0]!.place).toMatchObject({
      kind: "personal",
      name: "Persönlicher Bereich von Konto member",
    });
    // Neither does a page there offer them to be mentioned, an owner of the workspace least of all.
    const mentionable = await ok<{ data: { id: string }[] }>(
      call("guest", "GET", `/pages/${page.id}/mentionable`),
    );
    expect(mentionable.data.map(({ id }) => id).sort()).toEqual(
      [ids.member, ids.friend, ids.guest].sort(),
    );
  });
});

describe("a page of the team that names a hidden one", () => {
  it("shows that there is something without access, and nothing of it", async () => {
    admin(`INSERT INTO app.object_link (workspace_id, source_page_id, target_page_id) VALUES ('${ws.own}', '${team.page}', '${page.id}');
INSERT INTO app.account_group (id, workspace_id, name) VALUES ('${randomUUID()}', '${ws.own}', 'Runde');`);
    const links = await call("colleague", "GET", `/pages/${team.page}/links`);
    const text = await links.text();
    expect(links.status).toBe(200);
    expect(text).not.toContain(MARK);
    expect(text).not.toContain(page.id);
    expect(JSON.parse(text)).toMatchObject({ hidden: 1 });
    // Whoever has a personal area manages it, but that shows no group of the workspace.
    expect(acting("member", "SELECT count(*) FROM app.account_group;")).toBe(
      "0",
    );
  });
});

describe("the export of the workspace", () => {
  it("holds nothing of it, not even for whoever has it", async () => {
    forgetRequests();
    const naming = await ok(
      call(
        "member",
        "POST",
        `/teamspaces/${team.teamspace}/pages`,
        newPage("Nennt eine private", `:ref[x]{page="${page.id}"}`),
      ),
      201,
    );
    await ok(
      call("member", "PUT", `/pages/${naming.id}/links/page/${page.id}`),
    );
    await ok(
      call("member", "POST", `/teamspaces/${team.teamspace}/file-folders`, {
        name: "Teamordner",
      }),
      201,
    );
    for (const n of ["member", "friend", "owner"] as const) {
      const exported = await ok<{
        fileFolders: { name: string }[];
        pages: { id: string; links: object[]; hiddenLinks: number }[];
        notIncluded: object;
      }>(call(n, "GET", `/workspaces/${ws.own}/export`));
      const text = JSON.stringify(exported);
      for (const id of [
        ...[area, page.id, linking, trashed, file.id, MARK],
        ...[folder.id, filed.id, trashedFile.id],
      ]) {
        expect(text, n).not.toContain(id);
      }
      expect(
        exported.fileFolders.map(({ name }) => name),
        n,
      ).toEqual(n === "friend" ? [] : ["Teamordner"]);
      const shown = exported.pages.find(({ id }) => id === naming.id);
      if (n === "friend") expect(shown).toBeUndefined();
      else {
        expect(shown, n).toMatchObject({ links: [] });
        // The one in the text counts as well, once it is followed.
        expect(shown!.hiddenLinks, n).toBeGreaterThan(0);
        expect(exported.notIncluded, n).toMatchObject({
          projects: 0,
          teamspaces: 0,
        });
      }
    }
  }, 60_000);
});

describe("after the invitation and with a token that leaves personal areas out", () => {
  const without = createApiTokenValue();
  const links = async (who: Name | { token: string }, id: string) =>
    (await call(who, "GET", `/pages/${id}/links`)).text();
  /** By its id, file and folder by theirs, in the list of files, in the search, the notifications and the changes. */
  const reaches = async (who: Name | { token: string }) => {
    const seq = sql(
      `SELECT min(seq) - 1 FROM app.change WHERE workspace_id = '${ws.own}' AND object_id = '${page.id}'`,
    );
    const lists = [
      `/search?q=${MARK}`,
      "/notifications",
      `/workspaces/${ws.own}/changes?limit=100&after=${changeCursorAt(ws.own, Number(seq))}`,
    ];
    return [
      (await status(call(who, "GET", `/pages/${page.id}`))) === 200,
      (await status(call(who, "GET", `/files/${file.id}`))) === 200,
      (await status(call(who, "GET", `/file-folders/${folder.id}`))) === 200,
      JSON.stringify(
        await ok(call(who, "GET", `/workspaces/${ws.own}/file-entries`)),
      ).includes(file.id),
      ...(await Promise.all(
        lists.map(async (path) =>
          JSON.stringify(await ok(call(who, "GET", path))).includes(page.id),
        ),
      )),
    ];
  };
  const all = Array.from({ length: 7 }, () => true);
  const nothing = all.map(() => false);

  beforeAll(() => {
    forgetRequests();
    admin(`INSERT INTO app.api_token (user_id, name, token_hash, prefix, excludes_personal)
  VALUES ('${ids.member}', 'ohne', '${without.hash}', '${without.displayPrefix}', true);
INSERT INTO app.notification (account_id, event, events, page_id) VALUES
  ('${ids.member}', 'page_change', '{page_change}', '${page.id}'), ('${ids.friend}', 'page_change', '{page_change}', '${page.id}')
  ON CONFLICT DO NOTHING;`);
  });

  it("nothing of it is left, and a link does not tell when it is deleted", async () => {
    const make = async (n: Name, place: string) => {
      const { id } = await ok(
        call(n, "POST", `/${place}/pages`, newPage("Nennt")),
        201,
      );
      await ok(call(n, "PUT", `/pages/${id}/links/page/${page.id}`));
      return id;
    };
    const own = await ok(
      call("friend", "PUT", `/workspaces/${ws.own}/personal-area`),
    );
    const ofFriend = await make("friend", `personal-areas/${own.id}`);
    const ofTeam = await make("member", `teamspaces/${team.teamspace}`);
    expect(await reaches("friend")).toEqual(all);
    expect(await reaches("member")).toEqual(all);

    expect(
      await removePersonalMember(actor("member"), area, ids.friend),
    ).toMatchObject({ status: "removed" });
    for (const [who, id] of [
      ["friend", ofFriend],
      [without, ofTeam],
      ["owner", ofTeam],
    ] as const) {
      expect(await reaches(who)).toEqual(nothing);
      const seen = await throughTrash(page.id, () => links(who, id));
      expect(JSON.parse(seen[0])).toMatchObject({ data: [], hidden: 1 });
      expect(seen).toEqual([seen[0], seen[0], seen[0]]);
    }
  }, 60_000);
});
