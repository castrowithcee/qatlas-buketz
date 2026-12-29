import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { deleteAccount } from "@/lib/accounts/administration";
import { endpoints } from "@/lib/api/endpoints";
import {
  addBaseComment,
  addBaseMember,
  changeBaseMemberRole,
  createBase,
  createBaseEntry,
  createBaseField,
  createBaseTable,
  createBaseView,
  createOwnBase,
  deleteBaseEntry,
  getBase,
  getWorkspaceBases,
  listBasesPage,
  listOwnBases,
  removeBaseMember,
  writeBaseEntries,
} from "@/lib/bases";
import { listFilePlaces } from "@/lib/files";
import { listGroupCandidates } from "@/lib/groups";
import { PROJECT_PERMISSIONS } from "@/lib/permissions";
import { listPlaceMembers } from "@/lib/places";
import {
  deletePlace,
  listTrashedPlaces,
  restorePlace,
} from "@/lib/places/trash";
import { getSearchChoices, listRestoreTargets, search } from "@/lib/search";
import { listChanges } from "@/lib/sync";
import { createApiToken, listScopeOptions } from "@/lib/tokens";
import {
  acting,
  actor,
  admin,
  as,
  call,
  ids,
  ok,
  openSessions,
  role,
  roleId,
  setUp,
  sql,
  status,
  tearDown,
  team,
  ws,
  type Doc,
  type Name,
} from "./persoenlicher-bereich-daten";
import { filesScanned, waitFor } from "./stack";

// Bases in a personal area: how they arise, who may do what in them, what happens when somebody loses
// the right to have one or leaves, and that nobody but its owner and the invited learns of one: neither
// what is in it, nor how much, nor that it exists. What a base of the team tells of a link into one is
// in bases-persoenlich-verknuepfungen.test.ts. The operations run against the runtime role through
// psql-db.ts, the rest over the API.
vi.mock("@/lib/db", async () => import("./psql-db"));
vi.mock("@/lib/auth/access", () => {
  const passes = (headers: Headers) => ({
    ok: true,
    session: { user: { id: headers.get("x-account") } },
  });
  return {
    checkInstanceAdmin: passes,
    checkWorkspacePermission: passes,
    getSessionFor: (headers: Headers) => ({
      user: { id: headers.get("x-account") },
      session: { id: headers.get("x-account") },
    }),
  };
});
vi.mock("@/lib/auth/server", () => ({
  unusablePasswordHash: async () => "unusable",
  sendPasswordResetByAdmin: vi.fn(async () => true),
}));

const MARK = "Oboenkonzert";
const BASES = `/workspaces/${ws.own}/bases`;
/** Everybody who must not notice anything. */
const others = [
  "owner",
  "admin",
  "instance",
  "colleague",
  "guest",
  "outsider",
] as const satisfies readonly Name[];
const inside = ["owner", "admin", "colleague", "guest"] as const;
const member = actor("member");

/** Every address below a base, and what the workspace, its trash and the search answer. */
const readable = (values: Record<string, string>) =>
  endpoints
    .filter(
      ({ method, responses }) =>
        method === "GET" && responses[200] !== "events",
    )
    .map(({ path }) =>
      path
        .replace(/^\/api\/v1/, "")
        .replace(/\{(\w+)\}/g, (all, name: string) => values[name] ?? all),
    )
    // An export names the time it was made.
    .filter((path) => !path.includes("{") && !path.includes("/export"));
const forgetRequests = () => {
  const accounts = Object.values(ids)
    .map((id) => `'${id}'`)
    .join(",");
  admin(`DELETE FROM app.auth_rate_limit WHERE split_part(key, '|', 1) IN
  (SELECT id::text FROM app.api_token WHERE user_id IN (${accounts}) UNION SELECT unnest(ARRAY[${accounts}]));`);
};
const start = {} as Record<Name, string>;
async function read(who: Name) {
  const answers: string[] = [];
  for (const path of [
    ...readable({
      workspaceId: ws.own,
      baseId: team.base,
      fileId: team.file,
      pageId: team.page,
      taskId: team.task,
    }),
    `${BASES}?fields=id,name,personalAreaId,tables`,
    `${BASES}?personalAreaId=none`,
    `/search?q=${MARK}`,
    "/search?state=deleted",
    ...(start[who]
      ? [`/workspaces/${ws.own}/changes?after=${start[who]}`]
      : []),
  ]) {
    const response = await call(who, "GET", path);
    const text = await response.text();
    // A cursor of the changes is another one each time, and the end in the trash counts from now.
    const varying = /\/changes(\?|$)/.test(path)
      ? /"nextCursor":"[^"]*"/
      : path.endsWith("/deletion-preview")
        ? /"restorableUntil":"[^"]*"/
        : /$^/;
    answers.push(`${path} ${response.status} ${text.replace(varying, "")}`);
  }
  return answers;
}
const everything = async () => {
  forgetRequests();
  return Object.fromEntries(
    await Promise.all(others.map(async (n) => [n, await read(n)] as const)),
  );
};

let before: Awaited<ReturnType<typeof everything>>;
let base = "";
let area = "";
/** Everything in the base by the name of its parameter in an address. */
const own = {} as Record<string, string>;
let trashed = "";

const inWorkspace = (n: Name, key: string) =>
  admin(
    `UPDATE app.workspace_member SET role_id = ${role(key)} WHERE workspace_id = '${ws.own}' AND user_id = '${ids[n]}';`,
  );
const leave = (n: Name) =>
  admin(
    `DELETE FROM app.workspace_member WHERE workspace_id = '${ws.own}' AND user_id = '${ids[n]}';`,
  );
const join = (n: Name) =>
  admin(
    `INSERT INTO app.workspace_member (workspace_id, user_id, role_id) VALUES ('${ws.own}', '${ids[n]}', ${role("member")});`,
  );
const invite = async (n: Name, key: string) =>
  expect(
    await addBaseMember(member, base, { userId: ids[n], roleId: roleId(key) }),
  ).toEqual({ status: "added" });
const rename = async (n: Name) => {
  const found = await getBase(actor(n), base);
  return found
    ? status(
        call(n, "PATCH", `/bases/${base}`, {
          name: MARK,
          version: found.version,
        }),
      )
    : 404;
};
const addEntry = async (n: Name) =>
  (
    await createBaseEntry(actor(n), base, own.tableId!, {
      values: { [own.fieldId!]: MARK },
    })
  ).status;

beforeAll(async () => {
  setUp();
  openSessions();
  // The first reading may make something, such as the settings of an account.
  await everything();
  for (const n of inside) {
    const { nextCursor } = await ok<{ nextCursor: string }>(
      call(n, "GET", `/workspaces/${ws.own}/changes`),
    );
    start[n] = nextCursor;
  }
  before = await everything();

  const created = await ok(
    call("member", "POST", BASES, {
      name: MARK,
      description: MARK,
      personal: true,
    }),
    201,
  );
  base = created.id;
  area = created.personalAreaId as string;
  const table = await createBaseTable(member, base, { name: MARK });
  if (table.status !== "created") throw new Error(table.status);
  const tableId = table.table.id;
  const field = await createBaseField(member, base, tableId, {
    name: MARK,
    type: "text",
  });
  if (field.status !== "created") throw new Error(field.status);
  const fieldId = field.field.id;
  const entries = await writeBaseEntries(member, base, tableId, [
    { values: { [fieldId]: MARK } },
    { values: { [fieldId]: `${MARK} Papierkorb` } },
  ]);
  if (entries.status !== "written") throw new Error(entries.status);
  const [entryId, gone] = entries.results.map((one) =>
    "id" in one ? one.id : "",
  ) as [string, string];
  trashed = gone;
  expect(
    (await deleteBaseEntry(member, base, tableId, trashed, 1)).status,
  ).toBe("deleted");
  const view = await createBaseView(member, base, tableId, {
    name: MARK,
    presentation: "table",
    options: { fields: [fieldId] },
  });
  if (view.status !== "created") throw new Error(view.status);
  const comment = await addBaseComment(
    member,
    { baseId: base, tableId, entryId },
    MARK,
  );
  if (comment.status !== "created") throw new Error(comment.status);
  const file = await ok(
    call("member", "POST", `/bases/${base}/files?name=${MARK}.txt`, MARK),
    201,
  );
  const folder = await ok(
    call("member", "POST", `/bases/${base}/file-folders`, { name: MARK }),
    201,
  );
  const entry = `/bases/${base}/tables/${tableId}/entries/${entryId}`;
  await filesScanned(ws.own);
  // The second one lies in a teamspace.
  for (const id of [file.id, team.file]) {
    await ok(call("member", "POST", `${entry}/attachments`, { file: id }), 201);
  }
  Object.assign(own, {
    baseId: base,
    tableId,
    fieldId,
    entryId,
    viewId: view.view.id,
    commentId: comment.comment.id,
    fileId: file.id,
    folderId: folder.id,
  });
  await invite("friend", "project_viewer");
}, 240_000);
afterAll(tearDown);

describe("creating", () => {
  it("makes the area with it", async () => {
    expect(area).toBe(
      sql(
        `SELECT id FROM app.personal WHERE workspace_id = '${ws.own}' AND owner_id = '${ids.member}'`,
      ),
    );
    expect(await getBase(member, base)).toMatchObject({
      personalAreaId: area,
      name: MARK,
      description: MARK,
      roleName: "Verwalter",
      responsibleGroup: null,
    });
    // The rights come from the area, no membership says so.
    expect(
      sql(
        `SELECT count(*) FROM app.place_member WHERE place_id = '${base}' AND user_id = '${ids.member}'`,
      ),
    ).toBe("0");
  });

  it("is refused to a guest, and unknown to who is not in the workspace", async () => {
    const body = { name: "X", personal: true };
    expect(await status(call("guest", "POST", BASES, body))).toBe(403);
    expect(await status(call("outsider", "POST", BASES, body))).toBe(404);
    expect(await status(call("instance", "POST", BASES, body))).toBe(404);
    expect(
      await status(call("member", "POST", BASES, { ...body, name: " " })),
    ).toBe(400);
    expect(
      await status(
        call("member", "POST", BASES, {
          ...body,
          responsibleGroup: { id: randomUUID(), roleId: randomUUID() },
        }),
      ),
    ).toBe(400);
  });

  it("keeps its mark, which only the functions of the database set and take away", () => {
    for (const statement of [
      `UPDATE app.place SET area_id = NULL WHERE id = '${base}';`,
      `UPDATE app.place SET area_id = '${area}' WHERE id = '${team.base}';`,
    ]) {
      // Row level security leaves the runtime role no place to change.
      acting("member", statement);
      expect(() => admin(statement)).toThrow();
    }
    expect(
      sql(`SELECT area_id IS NULL FROM app.place WHERE id = '${team.base}'`),
    ).toBe("t");
  });

  it("the sets and the single answers agree", () => {
    const question = PROJECT_PERMISSIONS.map(
      (permission) =>
        `SELECT '${base}'::uuid IN (SELECT app.places_with_permission('${permission}')),
       app.has_place_permission('${base}', '${permission}'),
       app.acting_account() IN (SELECT app.accounts_with_permission('${base}', '${permission}'));`,
    ).join("\n");
    for (const n of ["member", ...others] as const) {
      const expected = n === "member" ? "t|t|t" : "f|f|f";
      expect(acting(n, question).split("\n"), n).toEqual(
        PROJECT_PERMISSIONS.map(() => expected),
      );
    }
  });
});

describe("for everybody who is not invited", () => {
  it("every answer is byte for byte the one from before", async () => {
    // Not empty: who is in the base of the team reads it all along.
    expect(before.colleague!.join("\n")).toContain(team.base);
    const after = await everything();
    for (const n of others) expect(after[n], n).toEqual(before[n]);
  }, 240_000);

  it("every address of it answers like what never was", async () => {
    forgetRequests();
    const invented = Object.fromEntries(
      Object.keys(own).map((name) => [name, randomUUID()]),
    );
    const bodies: Record<string, object> = {
      "PATCH /bases/{baseId}": { name: "X", version: 1 },
      "POST /bases/{baseId}/tables": { name: "X" },
      "POST /bases/{baseId}/file-folders": { name: "X" },
      "POST /bases/{baseId}/tables/{tableId}/entries": { values: {} },
      "PATCH /bases/{baseId}/tables/{tableId}/entries/{entryId}": {
        values: {},
        version: 1,
      },
      "POST /bases/{baseId}/tables/{tableId}/entries/{entryId}/comments": {
        body: "X",
      },
    };
    const below = endpoints.flatMap(({ method, path, responses }) => {
      const names = [...path.matchAll(/\{(\w+)\}/g)].map(([, name]) => name!);
      return names.includes("baseId") &&
        names.every((name) => name in own) &&
        responses[200] !== "events"
        ? { method, path: path.replace(/^\/api\/v1/, "") }
        : [];
    });
    expect(below.length).toBeGreaterThan(30);
    const files = ["", "/usages", "/versions"].map((more) => ({
      method: "GET",
      path: `/files/{fileId}${more}`,
    }));
    const asked = [...below, ...files];
    await Promise.all(
      others.map(async (n) => {
        for (const { method, path } of asked) {
          const ask = async (values: Record<string, string>) => {
            const response = await call(
              n,
              method,
              path.replace(/\{(\w+)\}/g, (_, name: string) => values[name]!),
              method === "GET" ? undefined : bodies[`${method} ${path}`],
              method === "GET" ? {} : { "If-Match": "1" },
            );
            let text = await response.text();
            for (const [name, id] of Object.entries(values)) {
              text = text.replaceAll(id, `?${name}?`);
            }
            return `${response.status} ${text}`;
          };
          const answer = await ask(own);
          expect(answer, `${n} ${method} ${path}`).toBe(await ask(invented));
          expect(answer, `${n} ${method} ${path}`).toMatch(/^4/);
        }
      }),
    );
    // The addresses are the right ones: whoever has it reads them.
    expect(await status(call("member", "GET", `/bases/${base}`))).toBe(200);
    expect(await status(call("friend", "GET", `/bases/${base}`))).toBe(200);
  }, 240_000);

  it("the filter by the area finds nothing, like an unknown one", async () => {
    for (const n of inside) {
      for (const id of [area, randomUUID()]) {
        expect(
          await ok(call(n, "GET", `${BASES}?personalAreaId=${id}`)),
          n,
        ).toMatchObject({ data: [] });
      }
    }
  });

  it("no list and no search of the interface has it", async () => {
    const found = async (n: Name) => {
      const who = actor(n);
      return JSON.stringify([
        await listBasesPage(who, ws.own, {
          archived: false,
          limit: 100,
          after: null,
        }),
        await listOwnBases(who, ws.own, { counts: true }),
        await getSearchChoices(who),
        await listFilePlaces(who, ws.own),
        await listRestoreTargets(who, ws.own),
        await search(who, {
          text: MARK,
          filter: {},
          limit: 10,
          after: null,
          counts: true,
        }),
        await search(who, {
          text: MARK,
          filter: { deleted: true },
          limit: 10,
          after: null,
          counts: true,
        }),
      ]);
    };
    for (const n of others) {
      expect(await getBase(actor(n), base), n).toBeNull();
      const lists = await found(n);
      for (const id of [base, area, ...Object.values(own), MARK]) {
        expect(lists, n).not.toContain(id);
      }
    }
    expect(await found("member")).toContain(own.entryId);
    // The overview of the bases of the team has it for nobody.
    for (const n of ["member", "friend", "owner"] as const) {
      const overview = await getWorkspaceBases(actor(n), ws.own, {
        archived: false,
        counts: true,
      });
      expect(JSON.stringify(overview), n).not.toContain(base);
    }
  });

  it("the database shows no row of it", () => {
    const rows = [
      `app.base WHERE id = '${base}'`,
      `app.place WHERE area_id IS NOT NULL`,
      `app.place_member WHERE place_id = '${base}'`,
      `app.base_table WHERE base_id = '${base}'`,
      `app.base_field WHERE base_id = '${base}'`,
      `app.base_entry WHERE base_id = '${base}'`,
      `app.base_view WHERE base_id = '${base}'`,
      `app.base_comment WHERE base_id = '${base}'`,
      `app.base_entry_file WHERE base_id = '${base}'`,
      `app.file WHERE id = '${own.fileId}'`,
      `app.file_folder WHERE id = '${own.folderId}'`,
      `app.change WHERE project_id = '${base}'`,
      `app.search_entry WHERE object_id IN ('${base}', '${own.entryId}')`,
      `app.search_trash_entry WHERE object_id = '${trashed}'`,
    ];
    const seen = (n: Name) =>
      acting(
        n,
        rows.map((from) => `SELECT EXISTS (SELECT 1 FROM ${from});`).join("\n"),
      ).split("\n");
    for (const n of others) expect(seen(n), n).toEqual(rows.map(() => "f"));
    // The questions are the right ones: whoever has it sees all of them.
    expect(seen("member")).toEqual(rows.map(() => "t"));
    for (const n of others) {
      expect(
        acting(
          n,
          `SELECT app.has_place_permission('${base}', 'project.view'), app.sees_base_entry('${own.entryId}'),
       app.area_owner('${base}') IS NULL, app.count_hidden_file_usages('${team.file}');`,
        ),
        n,
      ).toBe("f|f|t|0");
    }
  });

  it("nothing reaches the changes of the workspace", async () => {
    for (const n of inside) {
      const text = JSON.stringify(
        await listChanges(actor(n), ws.own, { after: 0, limit: 1000 }),
      );
      for (const id of [trashed, ...Object.values(own)]) {
        expect(text, n).not.toContain(id);
      }
    }
  });

  it("the numbers of an administrator do not count it", async () => {
    admin(
      `UPDATE app.base_entry_with_trash SET deleted_at = now() - interval '5 days' WHERE id = '${trashed}';`,
    );
    expect(
      sql(
        `SELECT app.unconfirmed_trash_loss('${ws.own}', 1, NULL, true, NULL)`,
      ),
    ).toBe("0");
    const usage = () =>
      acting(
        "owner",
        `SELECT members FROM app.role_usage('${ws.own}') WHERE role_id = ${role("project_viewer")};`,
      );
    const used = usage();
    await invite("colleague", "project_viewer");
    expect(usage()).toBe(used);
    expect(await removeBaseMember(member, base, ids.colleague)).toMatchObject({
      status: "removed",
    });
    const exported = await ok<{
      bases: { id: string }[];
      notIncluded: { bases: number };
    }>(call("member", "GET", `/workspaces/${ws.own}/export`));
    expect(exported.notIncluded.bases).toBe(0);
    expect(exported.bases.map(({ id }) => id)).toEqual([team.base]);
    expect(JSON.stringify(exported)).not.toContain(MARK);
  });
});

describe("the lists", () => {
  it("tell own bases apart", async () => {
    expect(await listOwnBases(member, ws.own, { counts: true })).toMatchObject({
      own: [
        {
          id: base,
          personalAreaId: area,
          owner: { id: ids.member },
          canEdit: true,
          canManage: true,
          tables: [{ id: own.tableId, name: MARK }],
          entryCount: 1,
        },
      ],
      shared: [],
      canCreate: true,
    });
    expect(
      await listOwnBases(actor("friend"), ws.own, { counts: false }),
    ).toMatchObject({
      own: [],
      shared: [
        {
          id: base,
          owner: { id: ids.member, name: "Konto member" },
          canEdit: false,
          canManage: false,
        },
      ],
      canCreate: true,
    });
    expect(
      await listOwnBases(actor("guest"), ws.own, { counts: false }),
    ).toEqual({ own: [], shared: [], canCreate: false });
    expect(
      await listOwnBases(actor("outsider"), ws.own, { counts: false }),
    ).toBeNull();
  });

  it("of the API have all of them, with a filter by the area", async () => {
    const found = async (n: Name, query = "") =>
      (
        await ok<{ data: Doc[] }>(
          call(n, "GET", `${BASES}?fields=id,personalAreaId${query}`),
        )
      ).data;
    expect((await found("member")).map(({ id }) => id).sort()).toEqual(
      [base, team.base].sort(),
    );
    for (const n of ["member", "friend"] as const) {
      expect(await found(n, `&personalAreaId=${area}`), n).toEqual([
        { id: base, personalAreaId: area },
      ]);
    }
    expect(await found("member", "&personalAreaId=none")).toEqual([
      { id: team.base, personalAreaId: null },
    ]);
  });
});

describe("invitations", () => {
  it("open the base and not the area, the other way round neither", async () => {
    expect(await status(call("friend", "GET", `/personal-areas/${area}`))).toBe(
      404,
    );
    const members = await listPlaceMembers("base", actor("friend"), base);
    if (members.status !== "ok") throw new Error(members.status);
    expect(
      members.members.map(({ userId, roleName, ownRoleId }) => [
        userId,
        roleName,
        ownRoleId !== null,
      ]),
    ).toEqual([
      [ids.friend, "Leser", true],
      [ids.member, "Verwalter", false],
    ]);
    admin(`INSERT INTO app.place_member (place_id, workspace_id, kind, user_id, role_id)
  VALUES ('${area}', '${ws.own}', 'personal', '${ids.guest}', ${role("project_viewer")});`);
    expect(await status(call("guest", "GET", `/bases/${base}`))).toBe(404);
    admin(
      `DELETE FROM app.place_member WHERE place_id = '${area}' AND user_id = '${ids.guest}';`,
    );
  });

  it("need a session, and take no manager, no group and not the owner", async () => {
    expect(
      await status(
        call("member", "POST", `/bases/${base}/members`, {
          accountId: ids.colleague,
          roleId: roleId("project_viewer"),
        }),
      ),
    ).toBe(403);
    const listed = await listPlaceMembers("base", member, base);
    if (listed.status !== "ok") throw new Error(listed.status);
    expect(listed.roles.map(({ name }) => name)).not.toContain("Verwalter");
    const manager = roleId("project_manager");
    const add = (n: Name, id: string) =>
      addBaseMember(member, base, { userId: ids[n], roleId: id });
    expect(await add("colleague", manager)).toEqual({ status: "invalid_role" });
    expect(await add("member", roleId("project_editor"))).toEqual({
      status: "already_member",
    });
    expect(
      await changeBaseMemberRole(member, base, ids.friend, manager),
    ).toEqual({ status: "invalid_role" });
    expect(await listGroupCandidates("base", member, base)).toBeNull();
    const group = randomUUID();
    admin(
      `INSERT INTO app.account_group (id, workspace_id, name) VALUES ('${group}', '${ws.own}', 'Gruppe');`,
    );
    for (const statement of [
      `INSERT INTO app.place_member (place_id, workspace_id, kind, user_id, role_id) VALUES ('${base}', '${ws.own}', 'base', '${ids.colleague}', ${role("project_manager")});`,
      `INSERT INTO app.place_member (place_id, workspace_id, kind, user_id, role_id) VALUES ('${base}', '${ws.own}', 'base', '${ids.member}', ${role("project_viewer")});`,
      `INSERT INTO app.place_group (place_id, workspace_id, kind, group_id, role_id) VALUES ('${base}', '${ws.own}', 'base', '${group}', ${role("project_viewer")});`,
    ]) {
      expect(() => admin(statement), statement).toThrow();
    }
  });

  it("make somebody edit and not manage", async () => {
    expect(await addEntry("friend")).toBe("forbidden");
    expect(
      await changeBaseMemberRole(
        member,
        base,
        ids.friend,
        roleId("project_editor"),
      ),
    ).toMatchObject({ status: "changed" });
    expect(await addEntry("friend")).toBe("created");
    expect(await rename("friend")).toBe(403);
  });
});

describe("a token", () => {
  const input = (more: object) => ({
    name: "Bereich",
    readOnly: false,
    workspaceIds: [] as string[],
    projectIds: [] as string[],
    teamspaceIds: [] as string[],
    baseIds: [] as string[],
    ...more,
  });

  it("without personal areas neither reaches nor creates one", async () => {
    const made = await createApiToken(
      as("member"),
      input({ workspaceIds: [ws.own], excludesPersonal: true }),
    );
    if (made.status !== "created") throw new Error(made.status);
    const { token } = made;
    expect(await status(call({ token }, "GET", `/bases/${base}`))).toBe(404);
    expect(await status(call({ token }, "GET", `/bases/${team.base}`))).toBe(
      200,
    );
    expect(
      (await ok<{ data: Doc[] }>(call({ token }, "GET", BASES))).data.map(
        ({ id }) => id,
      ),
    ).toEqual([team.base]);
    expect(
      await status(
        call({ token }, "POST", BASES, { name: "X", personal: true }),
      ),
    ).toBe(403);
    expect(
      await createApiToken(
        as("member"),
        input({ baseIds: [base], excludesPersonal: true }),
      ),
    ).toEqual({ status: "invalid_scope" });
  });

  it("can be for the base alone", async () => {
    const made = await createApiToken(as("member"), input({ baseIds: [base] }));
    if (made.status !== "created") throw new Error(made.status);
    const { token } = made;
    expect(await status(call({ token }, "GET", `/bases/${base}`))).toBe(200);
    expect(await status(call({ token }, "GET", `/bases/${team.base}`))).toBe(
      404,
    );
    const offered = async (n: Name) => {
      const options = await listScopeOptions(as(n));
      if (options.status !== "ok") throw new Error(options.status);
      return options.workspaces.flatMap(({ bases }) =>
        bases.map(({ id, personal }) => [id, personal]),
      );
    };
    expect(await offered("member")).toEqual(
      expect.arrayContaining([
        [base, true],
        [team.base, false],
      ]),
    );
    expect(await offered("owner")).toEqual([[team.base, false]]);
    expect(
      await createApiToken(as("owner"), input({ baseIds: [base] })),
    ).toEqual({ status: "invalid_scope" });
  });
});

describe("without the right to create bases", () => {
  it("a member still has own ones", async () => {
    const without = randomUUID();
    admin(`INSERT INTO app.role (id, workspace_id, level, key, name) VALUES ('${without}', '${ws.own}', 'workspace', 'nur_eigene', 'Nur eigene');
INSERT INTO app.role_permission (role_id, permission) VALUES ('${without}', 'personal.use');
UPDATE app.workspace_member SET role_id = '${without}' WHERE workspace_id = '${ws.own}' AND user_id = '${ids.friend}';`);
    expect(
      (await createBase(actor("friend"), ws.own, { name: "Team" })).status,
    ).toBe("forbidden");
    const made = await createOwnBase(actor("friend"), ws.own, {
      name: "Meine",
    });
    if (made.status !== "created") throw new Error(made.status);
    inWorkspace("friend", "member");
    // Not even to who shares another one with them.
    expect(await getBase(member, made.base.id)).toBeNull();
    admin(`DELETE FROM app.base WHERE id = '${made.base.id}';
DELETE FROM app.role WHERE id = '${without}';`);
  });
});

describe("without the right to a personal area", () => {
  it("the base can only be read, by the invited as well", async () => {
    expect(await rename("member")).toBe(200);
    inWorkspace("member", "guest");
    expect(await rename("member")).toBe(403);
    expect(await addEntry("member")).toBe("forbidden");
    expect(await getBase(actor("friend"), base)).not.toBeNull();
    expect(await addEntry("friend")).toBe("forbidden");
    expect(
      (await listOwnBases(member, ws.own, { counts: false }))!.canCreate,
    ).toBe(false);
    inWorkspace("member", "member");
    expect(await rename("member")).toBe(200);
    expect(await addEntry("friend")).toBe("created");
  });

  it("whoever is invited and leaves loses it", async () => {
    leave("friend");
    expect(await getBase(actor("friend"), base)).toBeNull();
    join("friend");
    expect(await getBase(actor("friend"), base)).toBeNull();
  });
});

describe("in the trash", () => {
  it("it is there for its owner alone, and comes back whole", async () => {
    const quiet = async () => {
      const [all, trash] = [[] as string[], [] as string[]];
      for (const n of others) {
        all.push(await (await call(n, "GET", `/bases/${base}`)).text());
        trash.push(
          await (
            await call(n, "GET", `/workspaces/${ws.own}/trash/places`)
          ).text(),
          await (await call(n, "GET", "/search?state=deleted")).text(),
        );
      }
      return [all, trash];
    };
    const was = await quiet();
    const { version } = (await getBase(member, base))!;
    expect(await deletePlace("base", member, base, version)).toMatchObject({
      status: "deleted",
    });
    expect(await quiet()).toEqual(was);
    expect(await getBase(member, base)).toBeNull();
    const deleted = (await listTrashedPlaces(member, ws.own, {
      limit: 10,
      after: null,
    }))!.items.find(({ id }) => id === base)!;
    for (const n of others) {
      expect(
        (await restorePlace("base", actor(n), base, deleted.version)).status,
        n,
      ).toBe("not_found");
    }
    expect(
      (await restorePlace("base", member, base, deleted.version)).status,
    ).toBe("restored");
    expect(await getBase(member, base)).toMatchObject({
      name: MARK,
      personalAreaId: area,
    });
  });
});

// The last one: the member is gone afterwards.
describe("whoever leaves", () => {
  it("takes the base from everybody, and nothing is lost until they are back", async () => {
    await invite("friend", "project_editor");
    leave("member");
    for (const n of ["member", "friend", ...others] as const) {
      expect(await getBase(actor(n), base), n).toBeNull();
    }
    // Only an inspection of the area still leads there.
    expect(
      sql(`SELECT '${base}' IN (SELECT app.places_of_area('${area}'))`),
    ).toBe("t");
    join("member");
    expect(await getBase(member, base)).toMatchObject({ name: MARK });
    expect(
      sql(`SELECT count(*) FROM app.base_entry WHERE base_id = '${base}'`),
    ).not.toBe("0");
  });

  it("for good has it deleted with the area", async () => {
    expect(await deleteAccount(as("instance"), ids.member)).toMatchObject({
      status: "deleted",
    });
    expect(sql(`SELECT count(*) FROM app.base WHERE id = '${base}'`)).toBe("1");
    admin(`UPDATE app.personal_departure SET left_at = now() - interval '9 days', warned_at = now() - interval '8 days',
       delete_at = now() WHERE area_id = '${area}';`);
    const left = await waitFor(
      async () =>
        sql(`SELECT app.purge_area('${area}', 100);
SELECT count(*) FROM app.place WHERE id IN ('${area}', '${base}')`)
          .split("\n")
          .at(-1)!,
      (count) => count === "0",
      30_000,
      100,
    );
    expect(left).toBe("0");
    expect(
      sql(
        `SELECT count(*) FROM app.base_entry_with_trash WHERE base_id = '${base}'`,
      ),
    ).toBe("0");
  });
});
