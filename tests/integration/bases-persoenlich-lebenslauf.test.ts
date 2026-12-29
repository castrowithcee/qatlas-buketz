import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { endpoints } from "@/lib/api/endpoints";
import {
  addBaseComment,
  addBaseMember,
  attachEntryFile,
  deleteBaseEntry,
  deleteBaseTable,
  getBase,
  getBaseEntry,
  getBaseField,
  handOverBases,
  listBaseEntries,
  listBasesPage,
  listLackingBaseFields,
  listOwnBases,
  previewBaseHandover,
  writeBaseEntries,
  type BaseHandoverPreview,
} from "@/lib/bases";
import { getFileDetails } from "@/lib/files";
import {
  extendFormerArea,
  listFormerAreas,
  type DepartureDays,
} from "@/lib/personal";
import { listPlaceMembers } from "@/lib/places";
import { deletePlace } from "@/lib/places/trash";
import { purgePlaces } from "@/lib/places/purge";
import {
  findHandoverCandidate,
  handOverProjects,
  type HandoverChoice,
} from "@/lib/projects";
import { search } from "@/lib/search";
import { listChanges } from "@/lib/sync";
import { got } from "./bases-papierkorb-daten";
import {
  addEntry,
  addField,
  ALL,
  countOf,
  member,
  newOwnBase,
  newTable,
  newTeamBase,
  secured,
  setUpBases,
  stored,
  type OwnBases,
} from "./bases-persoenlich-daten";
import { heldBy, MAY_NAME, rowsNaming } from "./nothing-left";
import {
  acting,
  actor,
  admin,
  ids,
  role,
  roleId,
  setUp,
  sql,
  tearDown,
  ws,
  type Name,
} from "./persoenlicher-bereich-daten";
import { waitFor } from "./stack";

// How a base in a personal area goes to the team, and what becomes of one when its owner leaves the
// workspace. The operations run against the runtime role through psql-db.ts, contents of files lie in a
// folder of this process.
vi.mock("@/lib/db", async () => import("./psql-db"));

const storage = mkdtempSync(join(tmpdir(), "bases-"));
const everybody = [
  "member",
  "friend",
  "colleague",
  "owner",
  "admin",
  "guest",
  "outsider",
  "instance",
] as const satisfies readonly Name[];
const namesOf = (readers: { id: string }[]) =>
  everybody.filter((n) => readers.some(({ id }) => id === ids[n]));
const to = (...managers: Name[]): HandoverChoice => ({
  managerIds: managers.map((n) => ids[n]),
});
const versionOf = (base: string) =>
  Number(sql(`SELECT version FROM app.base WHERE id = '${base}'`));
const handOver = (bases: string[], choice: HandoverChoice, who: Name) =>
  handOverBases(
    actor(who),
    ws.own,
    bases.map((id) => ({ id, version: versionOf(id) })),
    choice,
  );
const areaOf = (base: string) =>
  sql(`SELECT area_id FROM app.place WHERE id = '${base}'`);
const position = () =>
  Number(
    sql(
      `SELECT last_seq FROM app.change_head WHERE workspace_id = '${ws.own}'`,
    ),
  );
async function told(n: Name, after: number) {
  const changes = await listChanges(actor(n), ws.own, { after, limit: 1000 });
  if (changes.status !== "ok") throw new Error(changes.status);
  return changes.items.map(({ kind, type, id }) => ({ kind, type, id }));
}
const seenBy = async (base: string) => {
  const seeing: Name[] = [];
  for (const n of everybody) {
    if (await getBase(actor(n), base)) seeing.push(n);
  }
  return seeing;
};
/** The kinds of what the search finds of the word. */
async function found(n: Name, word: string) {
  // Entries are indexed a moment later.
  sql("SELECT app.index_waiting_entries()");
  const result = await search(actor(n), {
    text: word,
    filter: { workspace: [ws.own] },
    limit: 20,
    after: null,
    counts: false,
  });
  return result.items.map(({ kind }) => kind);
}
const inWorkspace = (n: Name, key: string) =>
  admin(
    `UPDATE app.workspace_member SET role_id = ${role(key)} WHERE workspace_id = '${ws.own}' AND user_id = '${ids[n]}';`,
  );

let own: OwnBases;

beforeAll(async () => {
  vi.stubEnv("PUBLIC_URL", "https://bases.example");
  vi.stubEnv("BETTER_AUTH_SECRET", "x".repeat(32));
  vi.stubEnv("STORAGE_DRIVER", "filesystem");
  vi.stubEnv("STORAGE_PATH", storage);
  vi.stubEnv("VIRUS_SCAN", "0");
  setUp();
  secured(ids.owner, ids.member);
  own = await setUpBases();
  const { bases, tables, entries, files } = own;
  const ref = { baseId: bases.reading, tableId: tables.books.id };
  for (const file of Object.values(files)) {
    expect(
      await attachEntryFile(member, { ...ref, entryId: entries.book }, file),
    ).toMatchObject({ status: "attached" });
  }
  got(
    await addBaseComment(member, { ...ref, entryId: entries.book }, "Harfe"),
    "created",
  );
  const gone = await addEntry(member, tables.books, {
    [tables.books.name]: "Papierkorb",
  });
  expect(
    (await deleteBaseEntry(member, bases.reading, ref.tableId, gone, 1)).status,
  ).toBe("deleted");
  expect(
    await addBaseMember(member, bases.reading, {
      userId: ids.friend,
      roleId: roleId("project_viewer"),
    }),
  ).toEqual({ status: "added" });
  expect(
    await addBaseMember(member, bases.shop, {
      userId: ids.colleague,
      roleId: roleId("project_manager"),
    }),
  ).toEqual({ status: "added" });
}, 240_000);
afterAll(() => {
  vi.unstubAllEnvs();
  tearDown();
  rmSync(storage, { recursive: true, force: true });
});

describe("handing over a base", () => {
  const preview = async (bases: string[], choice: HandoverChoice) => {
    const result = await previewBaseHandover(member, ws.own, bases, choice);
    if (result.status !== "ok") throw new Error(JSON.stringify(result));
    return result satisfies Extract<BaseHandoverPreview, { status: "ok" }>;
  };

  it("is only for the owner of the area in person", async () => {
    const { reading } = own.bases;
    const choice = to("member");
    const before = stored(reading);
    for (const [n, reason] of [
      // Invited, but it is not theirs.
      ["friend", "forbidden"],
      ["owner", "not_found"],
      ["admin", "not_found"],
      ["colleague", "not_found"],
      ["guest", "not_found"],
    ] as const) {
      const refused = {
        status: "refused",
        items: [{ id: reading, reason }],
      };
      expect(await handOver([reading], choice, n), n).toEqual(refused);
      expect(
        await previewBaseHandover(actor(n), ws.own, [reading], choice),
        n,
      ).toEqual(refused);
    }
    for (const n of ["outsider", "instance"] as const) {
      expect(await handOver([reading], choice, n), n).toEqual({
        status: "not_found",
      });
    }
    const token = randomUUID();
    admin(`INSERT INTO app.api_token (id, user_id, name, token_hash, prefix)
  VALUES ('${token}', '${ids.member}', 'uebergabe', '${"0".repeat(63)}1', 'bkz_');`);
    expect(
      await handOverBases(
        { ...member, tokenId: token },
        ws.own,
        [{ id: reading, version: versionOf(reading) }],
        choice,
      ),
    ).toEqual({ status: "forbidden" });
    // The database refuses on its own as well, also what is no base.
    for (const n of everybody.filter((n) => n !== "member")) {
      expect(
        acting(
          n,
          `SELECT app.hand_over_bases(ARRAY['${reading}']::uuid[], ARRAY['${ids[n]}']::uuid[], NULL, NULL);`,
        ),
        n,
      ).toContain("may not hand over the bases");
      expect(
        acting(
          n,
          `SELECT count(*) FROM app.handover_people('${reading}', '{}', NULL, NULL);
SELECT links, files FROM app.handover_private_links(ARRAY['${reading}']::uuid[]);`,
        ),
        n,
      ).toBe("0\n0|0");
    }
    expect(
      acting(
        "member",
        `SELECT app.hand_over_projects(ARRAY['${reading}']::uuid[], ARRAY['${ids.member}']::uuid[], NULL, NULL);`,
      ),
    ).toContain("ERROR");
    expect(
      await handOverProjects(
        member,
        ws.own,
        [{ id: reading, version: 1 }],
        choice,
      ),
    ).toEqual({
      status: "refused",
      items: [{ id: reading, reason: "not_found" }],
    });
    expect(areaOf(reading)).toBe(own.area);
    expect(stored(reading)).toEqual(before);
  }, 120_000);

  it("needs somebody who may create bases, and the state that was seen", async () => {
    const { reading } = own.bases;
    expect(
      await handOverBases(
        member,
        ws.own,
        [{ id: reading, version: 99 }],
        to("member"),
      ),
    ).toEqual({
      status: "refused",
      items: [
        {
          id: reading,
          reason: "version_conflict",
          currentVersion: versionOf(reading),
        },
      ],
    });
    expect(await handOver([], to("member"), "member")).toEqual({
      status: "wrong_number",
    });
    expect(await handOver([reading], to(), "member")).toEqual({
      status: "no_manager",
    });
    expect(await handOver([reading], to("outsider"), "member")).toEqual({
      status: "unknown_manager",
    });
    const personalOnly = randomUUID();
    admin(`INSERT INTO app.role (id, workspace_id, level, key, name) VALUES ('${personalOnly}', '${ws.own}', 'workspace', 'ohne_bases', 'Ohne Bases');
INSERT INTO app.role_permission (role_id, permission) VALUES ('${personalOnly}', 'personal.use'), ('${personalOnly}', 'projects.create');
UPDATE app.workspace_member SET role_id = '${personalOnly}' WHERE workspace_id = '${ws.own}' AND user_id = '${ids.member}';`);
    expect(await handOver([reading], to("member"), "member")).toEqual({
      status: "own_account_not_allowed",
    });
    expect(await handOver([reading], to("guest"), "member")).toEqual({
      status: "creator_needed",
    });
    const email = sql(
      `SELECT email FROM app.auth_user WHERE id = '${ids.guest}'`,
    );
    expect(
      await findHandoverCandidate(member, ws.own, email, "base"),
    ).toMatchObject({ status: "ok", candidate: { mayCreate: false } });
    inWorkspace("member", "member");
    expect(areaOf(reading)).toBe(own.area);
  });

  it("shows first who gets access and what stays hidden from them", async () => {
    const { bases, tables, fields } = own;
    const at = {
      baseId: bases.reading,
      tableId: tables.books.id,
      tableName: "Bücher",
    };
    const result = await preview([bases.reading], to("colleague"));
    expect(result).toMatchObject({
      bases: [
        {
          id: bases.reading,
          name: "Lesestoff",
          tables: 1,
          entries: 2,
          files: 1,
        },
      ],
      staysPrivate: {
        fields: [
          { ...at, id: fields.toNotes, name: "Zettel" },
          { ...at, id: fields.fromNotes, name: "Notizen" },
        ],
        links: 1,
        // In the field and attached.
        files: 2,
      },
      endingAppAccess: 0,
    });
    expect(namesOf(result.newReaders)).toEqual(["colleague", "owner"]);
    expect(namesOf(result.losingReaders)).toEqual(["member"]);
    expect(
      namesOf((await preview([bases.reading], to("member"))).losingReaders),
    ).toEqual([]);
    // Together nothing of one is private for the other.
    expect(
      (await preview([bases.reading, bases.secrets], to("member")))
        .staysPrivate,
    ).toEqual({ fields: [], links: 0, files: 2 });
    expect(areaOf(bases.reading)).toBe(own.area);
  });

  it("makes it one of the team for good, with everything in it", async () => {
    const { bases, tables, fields, entries, files } = own;
    const { books, orders } = tables;
    const order = (n: Name) =>
      getBaseEntry(actor(n), orders.base, orders.id, entries.order);
    // Until then the team only learns that something is hidden.
    expect(await order("colleague")).toMatchObject({
      links: { [fields.toBooks]: { targets: [], hidden: 1 } },
      lookups: { [fields.cost]: { hidden: 1 } },
    });
    expect(await seenBy(bases.reading)).toEqual(["member", "friend"]);
    expect(await found("owner", "Oboenschule")).toEqual([]);
    const before = stored(bases.reading);
    const start = position();

    expect(await handOver([bases.reading], to("colleague"), "member")).toEqual({
      status: "handed_over",
      bases: [{ id: bases.reading, name: "Lesestoff", visible: false }],
    });
    expect(stored(bases.reading)).toEqual(before);
    expect(areaOf(bases.reading)).toBe("");
    expect(await seenBy(bases.reading)).toEqual([
      "friend",
      "colleague",
      "owner",
    ]);
    expect(await getBase(actor("colleague"), bases.reading)).toMatchObject({
      personalAreaId: null,
      roleName: "Verwalter",
    });
    const members = await listPlaceMembers(
      "base",
      actor("owner"),
      bases.reading,
    );
    expect(members).toMatchObject({ status: "ok", canManage: true });
    expect(
      sql(`SELECT string_agg(m.user_id || ' ' || r.key, ',' ORDER BY r.key) FROM app.place_member m
  JOIN app.role r ON r.id = m.role_id WHERE m.place_id = '${bases.reading}'`),
    ).toBe(`${ids.colleague} project_manager,${ids.friend} project_viewer`);
    expect(
      (await listOwnBases(member, ws.own, { counts: false }))!.own,
    ).toEqual([expect.objectContaining({ id: bases.secrets })]);
    expect(
      (
        await listBasesPage(actor("owner"), ws.own, {
          ...ALL,
          archived: false,
          personalAreaId: null,
        })
      )?.items.map(({ id }) => id),
    ).toContain(bases.reading);

    // Links and formulas go on, and what leads into the other personal base stays hidden.
    for (const n of ["colleague", "owner"] as const) {
      expect(await order(n), n).toMatchObject({
        values: {
          [fields.toBooks]: [entries.first, entries.book],
          [fields.cost]: 32.5,
        },
        links: { [fields.toBooks]: { hidden: 0 } },
        lookups: {},
      });
      const book = await getBaseEntry(
        actor(n),
        books.base,
        books.id,
        entries.book,
      );
      expect(book, n).toMatchObject({
        name: "Oboenschule",
        description: "Klarinettenwort",
        values: {
          [fields.twice]: 40,
          [fields.reader]: ids.member,
          [fields.covers]: [files.own],
          [fields.sequel]: [entries.first],
        },
        links: { [fields.toNotes]: { targets: [], hidden: 1 } },
        files: { [fields.covers]: { hidden: 1 } },
        lookups: { [fields.fromNotes]: { hidden: 1 } },
      });
      expect(JSON.stringify(book), n).not.toContain("Fagott");
      expect(
        await getBaseField(actor(n), books.base, books.id, fields.toNotes),
        n,
      ).toMatchObject({ link: { kind: "entry", target: null } });
      expect(
        await getFileDetails(actor(n), ws.own, files.own),
        n,
      ).toMatchObject({ name: "Umschlag.txt" });
      expect(
        await getFileDetails(actor(n), ws.own, files.elsewhere),
        n,
      ).toBeNull();
      expect(await found(n, "Oboenschule"), n).toContain("base_entry");
      expect(await found(n, "Fagottgeheimnis"), n).toEqual([]);
      expect(await getBase(actor(n), bases.secrets), n).toBeNull();
    }
    expect(await found("colleague", "Klarinettenwort")).toContain("base_entry");
    expect(await getBaseEntry(member, books.base, books.id, entries.book)).toBe(
      null,
    );

    // Everybody hears what is theirs to know.
    const access = (kind: string) => ({
      kind,
      type: "base",
      id: bases.reading,
    });
    for (const n of ["colleague", "owner"] as const) {
      expect(await told(n, start), n).toContainEqual(access("access_gained"));
    }
    expect(await told("member", start)).toContainEqual(access("access_lost"));
    expect(await told("friend", start)).toContainEqual(access("upsert"));
    for (const n of ["admin", "guest"] as const) {
      expect(await told(n, start), n).toEqual([]);
    }
    // It does not go back.
    expect(await handOver([bases.reading], to("colleague"), "member")).toEqual({
      status: "refused",
      items: [{ id: bases.reading, reason: "not_found" }],
    });
  }, 120_000);

  it("tells the team then what is in its trash", async () => {
    const base = await newOwnBase(member, "Vorrat");
    const table = await newTable(member, base, "Regal");
    const { orders } = own.tables;
    const link = await addField(member, orders, {
      name: "Regal",
      type: "link",
      link: { kind: "entry", tableId: table.id, multiple: true },
    });
    expect((await deleteBaseTable(member, base, table.id, 1)).status).toBe(
      "deleted",
    );
    const lacking = async () =>
      (
        await listLackingBaseFields(actor("colleague"), orders.base, orders.id)
      ).has(link.id);
    expect(await lacking()).toBe(false);
    const start = position();
    expect(
      (await handOver([base], to("member", "colleague"), "member")).status,
    ).toBe("handed_over");
    expect(await lacking()).toBe(true);
    expect(await told("colleague", start)).toContainEqual({
      kind: "upsert",
      type: "base_field",
      id: link.id,
    });
  });

  it("takes several with a group, an archived one as it is, and all or nothing", async () => {
    const [first, second] = [
      await newOwnBase(member, "Pauken"),
      await newOwnBase(member, "Trommeln"),
    ];
    const foreign = await newOwnBase(actor("friend"), "Fremde Rasseln");
    admin(`UPDATE app.base SET archived_at = now() WHERE id = '${second}';`);
    const group = randomUUID();
    admin(`INSERT INTO app.account_group (id, workspace_id, name) VALUES ('${group}', '${ws.own}', 'Schlagwerk');
INSERT INTO app.account_group_member (group_id, workspace_id, user_id, lead) VALUES
  ('${group}', '${ws.own}', '${ids.member}', false), ('${group}', '${ws.own}', '${ids.admin}', true);`);
    const choice: HandoverChoice = {
      ...to("colleague"),
      responsibleGroup: { id: group, roleId: roleId("project_viewer") },
    };
    for (const [other, reason] of [
      [foreign, "not_found"],
      // The member manages it, but it is one of the team.
      [own.bases.shop, "forbidden"],
    ] as const) {
      const refused = { status: "refused", items: [{ id: other, reason }] };
      const mixed = [first, other, second];
      expect(await handOver(mixed, choice, "member")).toEqual(refused);
      expect(await previewBaseHandover(member, ws.own, mixed, choice)).toEqual(
        refused,
      );
      expect(
        acting(
          "member",
          `SELECT app.hand_over_bases(ARRAY['${mixed.join("','")}']::uuid[], ARRAY['${ids.colleague}']::uuid[], NULL, NULL);`,
        ),
      ).toContain("may not hand over the bases");
      expect([first, second].map(areaOf)).toEqual([own.area, own.area]);
    }

    const expected = await preview([first, second], choice);
    expect(expected.bases.map(({ id }) => id).toSorted()).toEqual(
      [first, second].toSorted(),
    );
    expect(namesOf(expected.newReaders)).toEqual([
      "colleague",
      "owner",
      "admin",
    ]);
    // Through the group.
    expect(expected.losingReaders).toEqual([]);
    expect(await handOver([first, second], choice, "member")).toMatchObject({
      status: "handed_over",
      bases: expect.arrayContaining([
        { id: first, name: "Pauken", visible: true },
        { id: second, name: "Trommeln", visible: true },
      ]),
    });
    for (const base of [first, second]) {
      expect(areaOf(base)).toBe("");
      expect(await seenBy(base)).toEqual([
        "member",
        "colleague",
        "owner",
        "admin",
      ]);
      expect(
        countOf(
          "place_group",
          `t.place_id = '${base}' AND t.group_id = '${group}' AND t.kind = 'base' AND t.responsible`,
        ),
      ).toBe(1);
      expect(await getBase(actor("colleague"), base)).toMatchObject({
        archived: base === second,
      });
    }
    expect(areaOf(foreign)).not.toBe("");
  }, 120_000);

  it("a token that leaves personal areas out sees it from then on, and never hands one over", async () => {
    const base = await newOwnBase(member, "Triangel");
    const tokenId = randomUUID();
    admin(`INSERT INTO app.api_token (id, user_id, name, token_hash, prefix, excludes_personal)
  VALUES ('${tokenId}', '${ids.member}', 'ohne', '${"0".repeat(63)}3', 'bkz_', true);`);
    const token = { ...member, tokenId };
    const choice = to("member", "colleague");
    expect(await getBase(token, base)).toBeNull();
    expect(
      await handOverBases(token, ws.own, [{ id: base, version: 1 }], choice),
    ).toEqual({ status: "forbidden" });
    const start = position();
    expect((await handOver([base], choice, "member")).status).toBe(
      "handed_over",
    );
    expect(await getBase(token, base)).toMatchObject({ name: "Triangel" });
    const changes = await listChanges(token, ws.own, {
      after: start,
      limit: 1000,
    });
    if (changes.status !== "ok") throw new Error(changes.status);
    expect(changes.items).toContainEqual(
      expect.objectContaining({
        kind: "access_gained",
        type: "base",
        id: base,
      }),
    );
  });

  it("is described in the contract as one for sessions", () => {
    const paths = endpoints
      .filter(({ path }) => path.includes("/base-handovers"))
      .map(({ method, path }) => `${method} ${path}`);
    expect(paths).toEqual([
      "POST /api/v1/workspaces/{workspaceId}/base-handovers/preview",
      "POST /api/v1/workspaces/{workspaceId}/base-handovers",
    ]);
  });
});

describe("when the owner leaves the workspace", () => {
  const ENTRIES = 250;
  const leave = () =>
    admin(
      `DELETE FROM app.workspace_member WHERE workspace_id = '${ws.own}' AND user_id = '${ids.member}';`,
    );
  let base = "";
  let trashed = "";
  let team = { base: "", id: "", name: "" };
  let link = "";
  let order = "";

  beforeAll(async () => {
    base = await newOwnBase(member, "Sammlung");
    const table = await newTable(member, base, "Marken");
    const written = await writeBaseEntries(
      member,
      base,
      table.id,
      Array.from({ length: ENTRIES }, (_, n) => ({
        values: { [table.name]: `Zimbelmarke ${n}` },
        description: n === 0 ? "Zimbelwort" : undefined,
      })),
    );
    if (written.status !== "written") throw new Error(written.status);
    const [first, second] = written.results.map((one) =>
      "id" in one ? one.id : "",
    ) as [string, string];
    got(
      await addBaseComment(
        member,
        { baseId: base, tableId: table.id, entryId: first },
        "Zimbelsatz",
      ),
      "created",
    );
    expect(
      (await deleteBaseEntry(member, base, table.id, second, 1)).status,
    ).toBe("deleted");
    const other = await newTable(member, base, "Alt");
    await addEntry(member, other, { [other.name]: "Zimbelrest" });
    expect((await deleteBaseTable(member, base, other.id, 1)).status).toBe(
      "deleted",
    );
    // One that is in the trash as a whole.
    trashed = await newOwnBase(member, "Weg");
    await newTable(member, trashed, "Leer");
    expect((await deletePlace("base", member, trashed, 1)).status).toBe(
      "deleted",
    );

    const who = actor("colleague");
    team = await newTable(who, await newTeamBase(who, "Tausch"), "Angebot");
    expect(
      await addBaseMember(member, base, {
        userId: ids.colleague,
        roleId: roleId("project_editor"),
      }),
    ).toEqual({ status: "added" });
    link = (
      await addField(who, team, {
        name: "Marke",
        type: "link",
        link: { kind: "entry", tableId: table.id, multiple: true },
      })
    ).id;
    order = await addEntry(who, team, {
      [team.name]: "Angebot 1",
      [link]: [first],
    });
  }, 120_000);

  it("the invitations into the bases end at once and for good, and nothing else does", async () => {
    const before = stored(base);
    expect(await seenBy(base)).toEqual(["member", "colleague"]);
    leave();
    expect(await seenBy(base)).toEqual([]);
    expect(countOf("place_member", `t.place_id = '${base}'`)).toBe(0);
    expect(await found("colleague", "Zimbelmarke")).toEqual([]);
    const at = [actor("colleague"), team.base, team.id, order] as const;
    expect(await getBaseEntry(...at)).toMatchObject({
      links: { [link]: { targets: [], hidden: 1 } },
    });
    // Owners learn of the area, not of what is in it.
    const former = await listFormerAreas(actor("owner"), ws.own);
    expect(former).toMatchObject({
      status: "ok",
      areas: [{ areaId: own.area, isDeleting: false }],
    });
    expect(JSON.stringify(former)).not.toContain("Sammlung");
    expect(
      await extendFormerArea(
        actor("owner"),
        ws.own,
        own.area,
        7 satisfies DepartureDays,
      ),
    ).toMatchObject({ status: "extended" });

    admin(
      `INSERT INTO app.workspace_member (workspace_id, user_id, role_id) VALUES ('${ws.own}', '${ids.member}', ${role("member")});`,
    );
    expect(await seenBy(base)).toEqual(["member"]);
    expect(stored(base)).toEqual(before);
    expect(
      await listBaseEntries(
        member,
        base,
        sql(
          `SELECT id FROM app.base_table_with_trash WHERE base_id = '${base}' AND deleted_at IS NULL`,
        ),
        { ...ALL, limit: 5 },
      ),
    ).toMatchObject({ status: "ok" });
  });

  it("everything in them is deleted after the time, a part at a time", async () => {
    leave();
    const held = heldBy(base, trashed, own.bases.secrets);
    expect(rowsNaming(held)).toMatchObject({
      base: 3,
      base_table_with_trash: expect.any(Number),
      base_field_with_trash: expect.any(Number),
      base_entry_with_trash: expect.any(Number),
      base_entry_description: 1,
      base_comment: 1,
      search_entry: expect.any(Number),
    });
    const teamVersion = sql(
      `SELECT version FROM app.base_entry WHERE id = '${order}'`,
    );
    const start = position();
    admin(`UPDATE app.personal_departure SET left_at = now() - interval '9 days', warned_at = now() - interval '8 days',
  delete_at = now() WHERE area_id = '${own.area}';`);
    const entriesLeft = () =>
      countOf("base_entry_with_trash", `t.base_id = '${base}'`);
    // No more than asked for at a time, whatever was done before.
    for (let i = 0; i < 100 && entriesLeft() > 0; i++) {
      const before = entriesLeft();
      sql(`SELECT app.purge_area('${own.area}', 100)`);
      expect(before - entriesLeft()).toBeLessThanOrEqual(100);
    }
    const left = await waitFor(
      async () => {
        await purgePlaces(() => false);
        // As the worker does with what waits for the index.
        sql("SELECT app.index_waiting_entries()");
        return Object.keys(rowsNaming(held)).filter(
          (name) => !MAY_NAME.includes(name),
        );
      },
      (names) => names.length === 0,
      30_000,
      200,
    );
    expect(left).toEqual([]);
    expect(countOf("personal", `t.id = '${own.area}'`)).toBe(0);
    expect(countOf("file", `t.id = '${own.files.elsewhere}'`)).toBe(0);

    // What the team has stays, also the base that was handed over.
    expect(await seenBy(own.bases.reading)).toEqual([
      "friend",
      "colleague",
      "owner",
    ]);
    const at = [actor("colleague"), team.base, team.id] as const;
    expect((await getBaseEntry(...at, order))!.version).toBe(
      Number(teamVersion),
    );
    expect((await listLackingBaseFields(...at)).has(link)).toBe(true);
    // Nobody hears that there was anything.
    for (const n of ["owner", "admin", "colleague", "friend"] as const) {
      const changes = await told(n, start);
      expect(
        changes.filter(({ id }) => held.includes(id)),
        n,
      ).toEqual([]);
    }
    for (const n of ["owner", "colleague"] as const) {
      expect(await found(n, "Zimbelmarke"), n).toEqual([]);
    }
  }, 120_000);
});
