import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { Actor } from "@/lib/auth/actor";
import {
  addBaseComment,
  addBaseMember,
  attachEntryFile,
  changeBaseEntry,
  changeBaseField,
  createBaseFieldOption,
  getBase,
  getBaseEntry,
  getBaseField,
  listBaseEntries,
  listBaseFieldOptions,
  listBaseFields,
  listBaseTables,
} from "@/lib/bases";
import {
  copyInspectedFile,
  copyInspectedTable,
  getInspectedArea,
  getInspectedBase,
  getInspectedEntry,
  getInspectedFile,
  getInspectedProject,
  getInspectedTable,
  listInspectedEntries,
  listInspectedEntryComments,
  listInspectedFiles,
  listInspectionLog,
  startInspection,
  withInspection,
} from "@/lib/inspection";
import { logText, omittedText } from "@/lib/inspection/text";
import { addPersonalMember, openPersonal } from "@/lib/personal";
import { search } from "@/lib/search";
import { listChanges } from "@/lib/sync";
import { got } from "./bases-papierkorb-daten";
import {
  addEntry,
  addField,
  ALL,
  member,
  newOwnBase,
  newTable,
  newTeamBase,
  secured,
  setUpBases,
  stored,
  type OwnBases,
} from "./bases-persoenlich-daten";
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
} from "./persoenlicher-bereich-daten";

// What whoever inspects a personal area reads of the bases in it and brings to the team, and that none of
// it goes without its entry in the log. The operations run against the runtime role through psql-db.ts,
// contents of files lie in a folder of this process.
vi.mock("@/lib/db", async () => import("./psql-db"));

const storage = mkdtempSync(join(tmpdir(), "bases-einsicht-"));
const owner = actor("owner");
/** The second one with the right, and with the inspection of somebody else. */
const partner: Actor = { accountId: randomUUID() };
const ownerToken: Actor = { ...owner, tokenId: randomUUID() };
const oldest = { ...ALL, descending: false };

let own: OwnBases;
/** Of the friend, whom the member did not let see anything. */
let foreign = "";
const genre = { id: "", novel: "", old: "" };
/** The owner manages it. */
let shelf = "";
let inspection = "";

/** Kind and object of the entries, the oldest first. */
const entries = (kind: "object_opened" | "copied") =>
  sql(
    `SELECT object_kind || ' ' || object_id FROM app.inspection_event WHERE inspection_id = '${inspection}' AND kind = '${kind}' ORDER BY seq`,
  )
    .split("\n")
    .filter(Boolean);
/** As if nothing had been opened for a while: each object gets a new entry then. */
const forget = () =>
  admin(
    `UPDATE app.inspection_event SET at = at - interval '1 hour' WHERE workspace_id = '${ws.own}';`,
  );
async function noted<T>(fn: () => Promise<T>) {
  forget();
  const count = entries("object_opened").length;
  const value = await fn();
  return { value, opened: entries("object_opened").slice(count) };
}

beforeAll(async () => {
  vi.stubEnv("PUBLIC_URL", "https://einsicht.example");
  vi.stubEnv("BETTER_AUTH_SECRET", "x".repeat(32));
  vi.stubEnv("STORAGE_DRIVER", "filesystem");
  vi.stubEnv("STORAGE_PATH", storage);
  vi.stubEnv("VIRUS_SCAN", "0");
  setUp();
  admin(`INSERT INTO app.auth_user (id, name, email, email_verified)
  VALUES ('${partner.accountId}', 'Konto partner', '${partner.accountId}@qatlas-one.test', true);
INSERT INTO app.workspace_member (workspace_id, user_id, role_id) VALUES ('${ws.own}', '${partner.accountId}', ${role("owner")});
INSERT INTO app.api_token (id, user_id, name, token_hash, prefix)
  VALUES ('${ownerToken.tokenId}', '${ids.owner}', 'einsicht', '${"0".repeat(63)}2', 'bkz_');`);
  secured(ids.owner, partner.accountId);
  own = await setUpBases();
  foreign = await newOwnBase(actor("friend"), "Fremdes");
  shelf = await newTeamBase(owner, "Regal");

  const { books } = own.tables;
  const { reading } = own.bases;
  const field = await addField(member, books, {
    name: "Art",
    type: "single_select",
  });
  genre.id = field.id;
  for (const [key, name] of [
    ["novel", "Roman"],
    ["old", "Vergriffen"],
  ] as const) {
    genre[key] = got(
      await createBaseFieldOption(member, reading, books.id, field.id, {
        name,
        color: "blue",
      }),
      "created",
    ).option.id;
  }
  const at = [member, reading, books.id] as const;
  const book = await getBaseEntry(...at, own.entries.book);
  got(
    await changeBaseEntry(...at, own.entries.book, {
      version: book!.version,
      values: { [genre.id]: genre.old },
      description: {
        revision: book!.descriptionRevision!,
        text:
          "Klarinettenwort, siehe [Fagott](https://einsicht.example/workspaces/" +
          `${ws.own}/bases/${own.bases.secrets})`,
      },
    }),
    "changed",
  );
  const price = await getBaseField(...at, own.fields.price);
  got(
    await changeBaseField(...at, own.fields.price, {
      version: price!.version,
      required: true,
    }),
    "changed",
  );
  const ref = { baseId: reading, tableId: books.id, entryId: own.entries.book };
  got(await addBaseComment(member, ref, "Harfenwort"), "created");
  expect(await attachEntryFile(member, ref, own.files.own)).toMatchObject({
    status: "attached",
  });
  admin(
    `UPDATE app.base_field_option SET active = false WHERE id = '${genre.old}';`,
  );

  const started = await startInspection(owner, ws.own, {
    memberId: ids.member,
    reason: "Vertretung",
    until: null,
  });
  if (!("id" in started)) throw new Error(started.status);
  inspection = started.id;
}, 240_000);
afterAll(() => {
  vi.unstubAllEnvs();
  tearDown();
  admin(`DELETE FROM app.auth_user WHERE id = '${partner.accountId}';`);
  rmSync(storage, { recursive: true, force: true });
});

/** Every operation that reads, with the entry it leaves and the words from inside that it shows. */
const WORDS = ["Oboenschule", "Klarinettenwort", "Harfenwort", "Fagott"];
const reading: [
  string,
  (who: Actor, id: string) => Promise<unknown>,
  () => string,
  string[],
][] = [
  [
    "a base",
    (who, id) => getInspectedBase(who, id, own.bases.reading),
    () => `base ${own.bases.reading}`,
    [],
  ],
  [
    "the files of a base",
    (who, id) =>
      listInspectedFiles(who, id, { kind: "base", id: own.bases.reading }, ALL),
    () => `base ${own.bases.reading}`,
    [],
  ],
  [
    "a table",
    (who, id) => getInspectedTable(who, id, own.tables.books.id),
    () => `base_table ${own.tables.books.id}`,
    [],
  ],
  [
    "the entries of a table",
    (who, id) => listInspectedEntries(who, id, own.tables.books.id, ALL),
    () => `base_table ${own.tables.books.id}`,
    ["Oboenschule"],
  ],
  [
    "an entry",
    (who, id) => getInspectedEntry(who, id, own.entries.book),
    () => `base_entry ${own.entries.book}`,
    ["Oboenschule", "Klarinettenwort", "Fagott"],
  ],
  [
    "the comments of an entry",
    (who, id) => listInspectedEntryComments(who, id, own.entries.book, oldest),
    () => `base_entry ${own.entries.book}`,
    ["Harfenwort"],
  ],
];

describe("reading", () => {
  it.each(reading)(
    "notes %s, once within minutes, and shows nothing beside it",
    async (_, read, entry, words) => {
      const first = await noted(() => read(owner, inspection));
      expect(first.value).not.toBeNull();
      expect(first.opened).toEqual([entry()]);
      const count = entries("object_opened").length;
      expect(await read(owner, inspection)).toEqual(first.value);
      expect(entries("object_opened")).toHaveLength(count);
      const shown = JSON.stringify(first.value);
      expect(WORDS.filter((word) => shown.includes(word))).toEqual(words);
      // Of the other personal base there is at most the word in the description above.
      expect(shown).not.toContain("Fagottgeheimnis");
    },
  );

  it.each(reading)("gives %s to nobody else", async (_, read) => {
    forget();
    const count = entries("object_opened").length;
    for (const who of [
      partner,
      member,
      ownerToken,
      ...(
        ["friend", "colleague", "admin", "outsider", "instance"] as const
      ).map(actor),
    ]) {
      expect(await read(who, inspection)).toBeNull();
    }
    expect(await read(owner, randomUUID())).toBeNull();
    expect(entries("object_opened")).toHaveLength(count);
  });

  it("without an open inspection an owner sees nothing, not even while one is open", async () => {
    const { reading: base } = own.bases;
    const { books } = own.tables;
    expect(await getBase(owner, base)).toBeNull();
    expect(
      await getBaseEntry(owner, base, books.id, own.entries.book),
    ).toBeNull();
    expect(
      acting(
        "owner",
        `SELECT count(*) FROM base_entry WHERE base_id = '${base}'; SELECT count(*) FROM base WHERE id = '${base}';`,
      ),
    ).toBe("0\n0");
  });

  it("shows the bases of the area, and of one its tables, fields and entries", async () => {
    const { bases, tables, fields, entries: rows, files } = own;
    expect(await getInspectedArea(owner, inspection)).toMatchObject({
      projects: [],
      bases: [
        { id: bases.reading, name: "Lesestoff" },
        { id: bases.secrets, name: "Nebensache" },
      ],
    });
    expect(await getInspectedBase(owner, inspection, bases.reading)).toEqual({
      base: {
        ...{ id: bases.reading, name: "Lesestoff" },
        ...{ description: "Lesestoff", archived: false },
      },
      tables: [
        {
          ...{ id: tables.books.id, name: "Bücher" },
          ...{ description: "", entryCount: 2 },
        },
      ],
    });
    expect(
      await getInspectedTable(owner, inspection, tables.books.id),
    ).toMatchObject({
      base: { id: bases.reading, name: "Lesestoff" },
      table: { id: tables.books.id, entryCount: 2 },
      options: {
        [genre.id]: [
          { id: genre.novel, name: "Roman", active: true },
          { id: genre.old, name: "Vergriffen", active: false },
        ],
      },
    });
    const page = await listInspectedEntries(
      owner,
      inspection,
      tables.books.id,
      { limit: 1, after: null },
    );
    expect(page).toMatchObject({ items: [{ id: rows.first }] });
    expect(
      await listInspectedEntries(owner, inspection, tables.books.id, {
        limit: 1,
        after: page!.next,
      }),
    ).toMatchObject({
      items: [{ id: rows.book }],
      people: { [ids.member]: "Konto member" },
      next: null,
    });
    expect(await getInspectedEntry(owner, inspection, rows.book)).toMatchObject(
      {
        base: { name: "Lesestoff" },
        table: { name: "Bücher" },
        entry: {
          values: { [fields.price]: 20, [fields.twice]: 40 },
          // Within the base, and into another one, which has its own entry in the log.
          links: {
            [fields.sequel]: { targets: [{ name: "Oboenbuch" }], hidden: 0 },
            [fields.toNotes]: { targets: [], hidden: 1 },
          },
          lookups: { [fields.fromNotes]: { hidden: 1 } },
          files: {
            [fields.covers]: { files: [{ id: files.own }], hidden: 1 },
          },
        },
        people: { [ids.member]: "Konto member" },
        attachments: { files: [{ id: files.own, name: "Umschlag.txt" }] },
      },
    );
    const file = await noted(() =>
      getInspectedFile(owner, inspection, files.own),
    );
    expect(file.opened).toEqual([`file ${files.own}`]);
    expect(file.value).toMatchObject({ preview: { text: "Deckel" } });
  });

  it("finds nothing that lies elsewhere, is something else or in the trash", async () => {
    const { bases, tables, entries: rows, area } = own;
    const { opened, value } = await noted(async () => [
      await getInspectedBase(owner, inspection, bases.shop),
      await getInspectedBase(owner, inspection, foreign),
      await getInspectedBase(owner, inspection, area),
      await getInspectedProject(owner, inspection, bases.reading),
      await getInspectedTable(owner, inspection, tables.orders.id),
      await getInspectedTable(owner, inspection, bases.reading),
      await getInspectedEntry(owner, inspection, rows.order),
      await getInspectedEntry(owner, inspection, tables.books.id),
      await getInspectedEntry(owner, inspection, "x"),
    ]);
    expect(value.every((one) => one === null)).toBe(true);
    expect(opened).toEqual([]);
    const trashed = await addEntry(member, tables.notes, {});
    admin(
      `UPDATE app.base_entry_with_trash SET deleted_at = now() WHERE id = '${trashed}';`,
    );
    expect(await getInspectedEntry(owner, inspection, trashed)).toBeNull();
  });

  it("leaves the search and the changes of who inspects as they are", async () => {
    const { books } = own.tables;
    const seq = `SELECT last_seq FROM app.change_head WHERE workspace_id = '${ws.own}'`;
    const start = Number(sql(seq));
    const entry = await addEntry(member, books, {
      [books.name]: "Celestaband",
      [own.fields.price]: 5,
    });
    await listInspectedEntries(owner, inspection, books.id, ALL);
    sql("SELECT app.index_waiting_entries()");
    const hits = async (who: Actor, text: string) => {
      const filter = { workspace: [ws.own] };
      const page = await search(who, {
        ...{ text, filter, limit: 20, after: null, counts: false },
      });
      return page.items.map(({ id }) => id);
    };
    expect(await hits(member, "Celestaband")).toContain(entry);
    expect(await hits(owner, "Celestaband")).toEqual([]);
    expect(await hits(owner, "Lesestoff")).toEqual([]);
    expect(Number(sql(seq))).toBeGreaterThan(start);
    const changes = await listChanges(owner, ws.own, {
      after: start,
      limit: 1000,
    });
    if (changes.status !== "ok") throw new Error(changes.status);
    expect(changes.items).toEqual([]);
    // As it was, for the tests after this one.
    admin(`DELETE FROM app.base_entry_with_trash WHERE id = '${entry}';`);
  });

  it("an open inspection in another workspace opens nothing here", async () => {
    const colleague = actor("colleague");
    const outsider = actor("outsider");
    admin(
      `INSERT INTO app.workspace_member (workspace_id, user_id, role_id) VALUES ('${ws.other}', '${ids.colleague}', ${role("member")});`,
    );
    secured(ids.outsider);
    const area = await openPersonal(colleague, ws.other);
    if (area.status !== "open") throw new Error(area.status);
    const there = await startInspection(outsider, ws.other, {
      memberId: ids.colleague,
      reason: "Vertretung",
      until: null,
    });
    if (!("id" in there)) throw new Error(there.status);
    expect(await getInspectedArea(outsider, there.id)).toMatchObject({
      id: area.personal.id,
    });
    const count = entries("object_opened").length;
    for (const id of [there.id, inspection]) {
      for (const [name, read] of reading) {
        expect(await read(outsider, id), name).toBeNull();
      }
      expect(
        (await copyInspectedTable(outsider, id, own.tables.books.id, shelf))
          .status,
      ).not.toBe("copied");
    }
    expect(entries("object_opened")).toHaveLength(count);
    expect(await getBase(outsider, own.bases.reading)).toBeNull();
  });

  it("never writes", async () => {
    const before = stored(own.bases.reading);
    const object = { kind: "base_table", id: own.tables.books.id } as const;
    for (const statement of [
      `UPDATE base_table SET name = 'x' WHERE id = '${object.id}'`,
      `DELETE FROM base_entry WHERE table_id = '${object.id}'`,
    ]) {
      await expect(
        withInspection(owner, inspection, object, (client) =>
          client.query(statement),
        ),
      ).rejects.toThrow("read-only");
    }
    expect(stored(own.bases.reading)).toEqual(before);
  });

  it("the log names the objects to who sees them, and only their kind to the rest", async () => {
    const read = async (who: Actor) => {
      const log = await listInspectionLog(who, ws.own, {
        mine: who === member,
        limit: 100,
        after: null,
      });
      return log!.items.flatMap((entry) =>
        entry.kind === "object_opened"
          ? logText(entry, { mine: who === member, timeZone: "Europe/Berlin" })
          : [],
      );
    };
    const mine = "aus deinem persönlichen Bereich geöffnet";
    expect(await read(member)).toEqual(
      expect.arrayContaining([
        `hat die Base „Lesestoff“ ${mine}`,
        `hat die Tabelle „Bücher“ ${mine}`,
        `hat den Eintrag „Oboenschule“ ${mine}`,
      ]),
    );
    const others = (await read(partner)).join("\n");
    expect(others).toContain("hat einen Eintrag aus dem persönlichen Bereich");
    for (const word of ["Lesestoff", "Bücher", "Oboenschule"]) {
      expect(others).not.toContain(word);
    }
  });
});

describe("copying a table", () => {
  const copy = (who = owner, base = shelf, table = own.tables.books.id) =>
    copyInspectedTable(who, inspection, table, base);
  const tablesOf = async (base: string) =>
    (await listBaseTables(owner, base, ALL))!.items;

  it("makes a table of the team out of it, with fixed values", async () => {
    const before = stored(own.bases.reading);
    const { value, opened } = await noted(() => copy());
    if (value.status !== "copied") throw new Error(value.status);
    expect(opened).toEqual([`base_table ${own.tables.books.id}`]);
    expect(entries("copied")).toEqual([`base_table ${own.tables.books.id}`]);
    expect(stored(own.bases.reading)).toEqual(before);
    expect(value.omitted.toSorted()).toEqual([
      "attachments",
      "comments",
      "defaults",
      "links",
      "links_as_text",
      "results",
    ]);
    expect(omittedText(value.omitted)).toContain("Kommentare");

    expect(await tablesOf(shelf)).toMatchObject([
      { id: value.id, name: "Bücher", entryCount: 2 },
    ]);
    const fields = (await listBaseFields(owner, shelf, value.id, ALL))!.items;
    expect(fields.map(({ name, type }) => [name, type])).toEqual([
      ["Name", "text"],
      ["Preis", "number"],
      ["Doppelt", "number"],
      ["Leser", "person"],
      ["Bild", expect.stringMatching(/text$/)],
      ["Zettel", expect.stringMatching(/text$/)],
      ["Notizen", expect.stringMatching(/text$/)],
      ["Folgt auf", expect.stringMatching(/text$/)],
      ["Art", "single_select"],
    ]);
    const field = (name: string) => fields.find((one) => one.name === name)!;
    expect(field("Preis")).toMatchObject({
      format: { kind: "currency", currency: "EUR" },
      required: false,
    });
    const options = await listBaseFieldOptions(
      owner,
      shelf,
      value.id,
      field("Art").id,
      ALL,
    );
    expect(options!.items).toMatchObject([
      { name: "Roman", active: true },
      { name: "Vergriffen", active: false },
    ]);
    const rows = await listBaseEntries(owner, shelf, value.id, {
      ...ALL,
      descriptions: true,
    });
    if (rows.status !== "ok") throw new Error(rows.status);
    expect(rows.items.map(({ name }) => name)).toEqual([
      "Oboenbuch",
      "Oboenschule",
    ]);
    const book = rows.items[1]!;
    expect(book).toMatchObject({
      values: {
        [field("Preis").id]: 20,
        [field("Doppelt").id]: 40,
        [field("Leser").id]: ids.member,
        [field("Bild").id]: "Umschlag.txt",
        [field("Folgt auf").id]: "Oboenbuch",
        [field("Art").id]: options!.items[1]!.id,
      },
      description: expect.stringContaining("Klarinettenwort"),
    });
    // Neither what the owner does not see nor the way to it.
    expect(book.values).not.toHaveProperty(field("Zettel").id);
    expect(book.description).not.toContain(own.bases.secrets);
    expect(JSON.stringify(rows.items)).not.toContain("Fagottgeheimnis");
  });

  it("goes only to a base of the team that the account manages", async () => {
    const ownersOwn = await newOwnBase(owner, "Privates Regal");
    const count = entries("copied").length;
    const total = () => sql("SELECT count(*) FROM app.base_table_with_trash");
    const tables = total();
    for (const base of [ownersOwn, own.bases.reading, randomUUID()]) {
      expect((await copy(owner, base)).status, base).toMatch(
        /^(place_forbidden|place_not_found|not_found)$/,
      );
    }
    for (const who of [partner, member, ownerToken, actor("admin")]) {
      expect((await copy(who)).status).not.toBe("copied");
    }
    for (const table of [own.tables.orders.id, randomUUID()]) {
      expect((await copy(owner, shelf, table)).status).toBe("not_open");
    }
    expect(total()).toBe(tables);
    expect(entries("copied")).toHaveLength(count);
  });

  it("is refused as a whole above its limit", async () => {
    const { notes } = own.tables;
    const count = () =>
      Number(
        sql(
          `SELECT count(*) FROM app.base_entry WHERE table_id = '${notes.id}'`,
        ),
      );
    expect(count()).toBe(1);
    admin(`INSERT INTO app.base_entry_with_trash (workspace_id, base_id, table_id, position)
  SELECT workspace_id, base_id, id, 1000 + n FROM app.base_table, generate_series(1, 5000) n WHERE id = '${notes.id}';`);
    expect(await copy(owner, shelf, notes.id)).toEqual({ status: "too_large" });
  });
});

describe("copying what leads to places that the account sees by itself", () => {
  it("leaves all of it out, with everything that depends on it", async () => {
    const { tables, fields, bases, area, entries: rows } = own;
    const { books } = tables;
    const count = await addField(member, books, {
      name: "Anzahl",
      type: "lookup",
      lookup: { linkFieldId: fields.toNotes, aggregation: "count" },
    });
    await addField(member, books, {
      name: "Vorgänger",
      type: "lookup",
      lookup: { linkFieldId: fields.sequel, aggregation: "count" },
    });
    const direct = await addField(member, books, {
      name: "Direkt",
      type: "formula",
      formula: { stored: `{#${count.id}} + 100` },
    });
    await addField(member, books, {
      name: "Mittelbar",
      type: "formula",
      formula: { stored: `{#${direct.id}} * 7` },
    });
    // A field of the own area of the owner too, where the member is invited.
    const ownersBase = await newOwnBase(owner, "Eigenes des Owners");
    const ownersTable = await newTable(owner, ownersBase, "Privat");
    const ownersEntry = await addEntry(owner, ownersTable, {
      [ownersTable.name]: "Spinettgeheimnis",
    });
    const invited = { roleId: roleId("project_viewer") };
    for (const added of [
      addBaseMember(owner, ownersBase, { userId: ids.member, ...invited }),
      addBaseMember(member, bases.secrets, { userId: ids.owner, ...invited }),
      addPersonalMember(member, area, { userId: ids.owner, ...invited }),
    ]) {
      expect(await added).toMatchObject({ status: "added" });
    }
    const toOwner = await addField(member, books, {
      name: "Owner",
      type: "link",
      link: { kind: "entry", tableId: ownersTable.id, multiple: true },
    });
    const at = [member, bases.reading, books.id, rows.book] as const;
    got(
      await changeBaseEntry(...at, {
        version: (await getBaseEntry(...at))!.version,
        values: { [toOwner.id]: [ownersEntry] },
      }),
      "changed",
    );

    const secrets = ["Fagottgeheimnis", "Spinettgeheimnis", "Foto.txt"];
    // The owner may read them there anyway, so the inspection shows them.
    const shown = JSON.stringify(
      await getInspectedEntry(owner, inspection, rows.book),
    );
    for (const word of secrets) expect(shown).toContain(word);
    expect(shown).toContain("707");

    const target = await newTeamBase(owner, "Regal ohne Geheimnis");
    const result = await copyInspectedTable(
      owner,
      inspection,
      books.id,
      target,
    );
    if (result.status !== "copied") throw new Error(result.status);
    expect(result.omitted).toEqual(
      expect.arrayContaining(["links", "attachments"]),
    );
    const copy = await listBaseEntries(owner, target, result.id, {
      ...ALL,
      descriptions: true,
    });
    if (copy.status !== "ok") throw new Error(copy.status);
    const text = JSON.stringify(copy.items);
    for (const word of secrets) expect(text).not.toContain(word);
    const copied = (await listBaseFields(owner, target, result.id, ALL))!.items;
    const idOf = (name: string) => copied.find((one) => one.name === name)!.id;
    const book = copy.items.find(({ name }) => name === "Oboenschule")!;
    for (const name of [
      ...["Zettel", "Notizen", "Anzahl", "Direkt", "Mittelbar", "Owner"],
    ]) {
      expect(book.values, name).not.toHaveProperty(idOf(name));
    }
    // Nothing but what lies in the base itself, as before.
    const kinds = await listBaseFieldOptions(
      owner,
      target,
      result.id,
      idOf("Art"),
      ALL,
    );
    expect(book.values).toEqual({
      [idOf("Name")]: "Oboenschule",
      [idOf("Preis")]: 20,
      [idOf("Doppelt")]: 40,
      [idOf("Leser")]: ids.member,
      [idOf("Art")]: kinds!.items[1]!.id,
      [idOf("Bild")]: "Umschlag.txt",
      [idOf("Folgt auf")]: "Oboenbuch",
      [idOf("Vorgänger")]: 1,
    });
    // Only the copy did without the rights.
    expect(await getBase(owner, bases.secrets)).not.toBeNull();
    expect(await getBase(owner, ownersBase)).not.toBeNull();
  }, 120_000);
});

it("a file of a base goes to the team by itself", async () => {
  const result = await copyInspectedFile(owner, inspection, own.files.own, {
    kind: "teamspace",
    id: sql(
      `SELECT id FROM app.teamspace WHERE workspace_id = '${ws.own}' LIMIT 1`,
    ),
  });
  expect(result).toMatchObject({ status: "copied" });
  expect(entries("copied").at(-1)).toBe(`file ${own.files.own}`);
});
