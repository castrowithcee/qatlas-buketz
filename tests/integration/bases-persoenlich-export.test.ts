import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  addBaseComment,
  addBaseMember,
  attachEntryFile,
  deleteBaseEntry,
  getBaseEntry,
  removeBaseMember,
  writeBaseEntries,
} from "@/lib/bases";
import { exportOwnArea } from "@/lib/export/own-area";
import { cutEntries, parsePart } from "@/lib/import/bases/cut";
import {
  baseExportSchema,
  baseFormatSchema,
  checkEntry,
  entrySchema,
  structureSchema,
} from "@/lib/import/bases/format";
import { got } from "./bases-papierkorb-daten";
import {
  addEntry,
  addField,
  member,
  newOwnBase,
  newTable,
  newTeamBase,
  setUpBases,
  type OwnBases,
} from "./bases-persoenlich-daten";
import {
  actor,
  ids,
  roleId,
  setUp,
  tearDown,
  ws,
} from "./persoenlicher-bereich-daten";
import { driverDates } from "./psql-db";
import { unpacked } from "./unpacked";

// The bases in the export of the own personal area, in the open format that the import reads. Everything
// runs in this process against the runtime role, in one transaction for each operation instead of the
// snapshot of a real export.
vi.mock("@/lib/db", async () => import("./psql-db"));
vi.mock("@/lib/db/snapshot", () => ({
  openSnapshot: async () => ({
    status: "open",
    snapshot: {
      run: (fn: () => unknown) => fn(),
      leave: async () => {},
      keep: async () => {},
      close: async () => {},
    },
  }),
  outsideSnapshot: (fn: () => unknown) => fn(),
}));

const storage = mkdtempSync(join(tmpdir(), "bases-export-"));
/** More than what is read at a time. */
const MORE = 450;
let own: OwnBases;
/** A field that leads into a base of the team that the member does not see any more. */
let lost = "";
let archive: Map<string, Buffer>;

async function exported(who = member) {
  const result = await exportOwnArea(who, ws.own, {
    authenticated: async () => true,
    limit: { key: "test", places: 1 },
  });
  return result.status === "ok"
    ? unpacked(Buffer.concat(await Array.fromAsync(result.chunks)))
    : null;
}
const json = (name: string) => JSON.parse(archive.get(name)!.toString());

beforeAll(async () => {
  vi.stubEnv("PUBLIC_URL", "https://export.example");
  vi.stubEnv("BETTER_AUTH_SECRET", "x".repeat(32));
  vi.stubEnv("STORAGE_DRIVER", "filesystem");
  vi.stubEnv("STORAGE_PATH", storage);
  vi.stubEnv("VIRUS_SCAN", "0");
  driverDates.on = true;
  setUp();
  own = await setUpBases();
  const { bases, tables, entries, files } = own;
  const { books, notes } = tables;

  const colleague = actor("colleague");
  const team = await newTable(
    colleague,
    await newTeamBase(colleague, "Kundenliste"),
    "Kunden",
  );
  const customer = await addEntry(colleague, team, {
    [team.name]: "Hornkunde",
  });
  expect(
    await addBaseMember(colleague, team.base, {
      userId: ids.member,
      roleId: roleId("project_editor"),
    }),
  ).toEqual({ status: "added" });
  lost = (
    await addField(member, books, {
      name: "Kunde",
      type: "link",
      link: { kind: "entry", tableId: team.id, multiple: true },
    })
  ).id;
  await addEntry(member, books, { [lost]: [customer] }, "Verborgenes Ziel");
  expect(
    await removeBaseMember(colleague, team.base, ids.member),
  ).toMatchObject({ status: "removed" });

  const ref = {
    baseId: bases.reading,
    tableId: books.id,
    entryId: entries.book,
  };
  for (const body of ["Erster Satz", "Zweiter Satz"]) {
    got(await addBaseComment(member, ref, body), "created");
  }
  expect(await attachEntryFile(member, ref, files.elsewhere)).toMatchObject({
    status: "attached",
  });
  const trashed = await addEntry(member, books, {
    [books.name]: "Papierkorbwort",
  });
  expect(
    (await deleteBaseEntry(member, bases.reading, books.id, trashed, 1)).status,
  ).toBe("deleted");
  const written = await writeBaseEntries(
    member,
    bases.secrets,
    notes.id,
    Array.from({ length: MORE }, (_, n) => ({
      values: { [notes.name]: `Zettel ${n}` },
    })),
  );
  expect(written.status).toBe("written");
  archive = (await exported())!;
}, 240_000);
afterAll(() => {
  vi.unstubAllEnvs();
  tearDown();
  rmSync(storage, { recursive: true, force: true });
});

describe("the archive", () => {
  it("lists the own bases, and has each in a file with its files beside it", () => {
    const { bases, files } = own;
    expect(json("export.json")).toMatchObject({
      notIncluded: { bases: 0 },
      bases: [
        { id: bases.reading, name: "Lesestoff", path: "bases/Lesestoff.json" },
        {
          id: bases.secrets,
          name: "Nebensache",
          path: "bases/Nebensache.json",
        },
      ],
      files: expect.arrayContaining([
        expect.objectContaining({ id: files.own, baseId: bases.reading }),
        expect.objectContaining({ id: files.elsewhere, personalId: own.area }),
      ]),
    });
    expect(archive.get(`files/${files.own}/Umschlag.txt`)?.toString()).toBe(
      "Deckel",
    );
  });

  it("has everything of an entry in the open format", () => {
    const { bases, tables, fields, entries, files } = own;
    const document = json("bases/Lesestoff.json");
    expect(baseFormatSchema.safeParse(document).error).toBeUndefined();
    // Nothing in it that the schema does not describe.
    expect(baseExportSchema.parse(document)).toEqual(document);
    expect(document).toMatchObject({
      format: "qatlas-one-base",
      formatVersion: 1,
      source: `qatlas-one:${bases.reading}`,
      base: { name: "Lesestoff", description: "Lesestoff" },
      persons: [{ id: ids.member, name: "Konto member" }],
    });
    const [table, ...others] = document.tables;
    expect(others).toEqual([]);
    expect(table).toMatchObject({ id: tables.books.id, name: "Bücher" });
    const outside = {
      base: { id: bases.secrets, name: "Nebensache" },
      table: { id: tables.notes.id, name: "Zettel" },
    };
    expect(table.fields).toMatchObject([
      { name: "Name", type: "text" },
      { type: "number", format: { kind: "currency", currency: "EUR" } },
      {
        type: "number",
        sourceType: "formula",
        formula: `{#${fields.price}} * 2`,
      },
      { type: "person" },
      { type: "file" },
      { type: "link", link: { multiple: true, outside } },
      { type: "lookup", lookup: { link: fields.toNotes, outside } },
      { type: "link", link: { multiple: false, table: tables.books.id } },
      // What it leads to is not told, not even its name.
      { id: lost, type: "link", link: { kind: "entry", multiple: true } },
    ]);
    expect(table.fields.at(-1).link).not.toHaveProperty("outside");
    expect(table.entries).toHaveLength(3);
    const [, book, hidden] = table.entries;
    expect(book).toEqual({
      id: entries.book,
      description: "Klarinettenwort",
      values: {
        [tables.books.name]: "Oboenschule",
        [fields.price]: 20,
        [fields.twice]: 40,
        [fields.reader]: ids.member,
        [fields.covers]: [files.own, files.elsewhere],
        [fields.toNotes]: [{ id: entries.note, name: "Fagottgeheimnis" }],
        [fields.fromNotes]: ["Fagottgeheimnis"],
        [fields.sequel]: [entries.first],
        [lost]: [],
      },
      ...{ createdBy: ids.member, updatedBy: ids.member },
      createdAt: expect.stringMatching(/Z$/),
      updatedAt: expect.stringMatching(/Z$/),
      attachments: { files: [files.elsewhere], hidden: 0, unavailable: 0 },
    });
    expect(table.comments).toEqual(
      ["Erster Satz", "Zweiter Satz"].map((body) => ({
        id: expect.any(String),
        entry: entries.book,
        author: {
          ...{ type: "account", tokenName: null },
          account: { id: ids.member, name: "Konto member" },
        },
        createdAt: expect.stringMatching(/Z$/),
        ...{ editedAt: null, deletedAt: null, body },
      })),
    );
    expect(hidden).toMatchObject({
      description: "Verborgenes Ziel",
      hidden: { [lost]: 1 },
    });
    expect(hidden.values).not.toHaveProperty(lost);
    expect(document.files).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: files.own,
          path: `files/${files.own}/Umschlag.txt`,
          sha256: expect.stringMatching(/^[0-9a-f]{64}$/),
        }),
        expect.objectContaining({
          id: files.elsewhere,
          path: `files/${files.elsewhere}/Foto.txt`,
        }),
      ]),
    );
    for (const { path } of document.files)
      expect([...archive.keys()]).toContain(path);
    for (const [name, content] of archive) {
      const found = content.toString();
      expect(found, name).not.toContain("Hornkunde");
      expect(found, name).not.toContain("Kundenliste");
      expect(found, name).not.toContain("Papierkorbwort");
    }
  });

  it("has each table as CSV as well, with names instead of ids", () => {
    expect(
      [...archive.keys()].filter((name) => name.startsWith("bases/")),
    ).toEqual([
      ...["bases/Lesestoff.json", "bases/Lesestoff/Bücher.csv"],
      ...["bases/Nebensache.json", "bases/Nebensache/Zettel.csv"],
    ]);
    const text = archive.get("bases/Lesestoff/Bücher.csv")!.toString();
    const row = text.split(`"${own.entries.book}"`)[1]!;
    for (const cell of [
      ...[`"Oboenschule"`, `"20"`, `"40"`, `"Konto member"`, `"Oboenbuch"`],
      ...[`"Umschlag.txt|Foto.txt"`, `"Fagottgeheimnis"`, `"Klarinettenwort"`],
    ]) {
      expect(row).toContain(cell);
    }
    const notes = archive.get("bases/Nebensache/Zettel.csv")!.toString();
    expect(notes.trimEnd().split("\r\n")).toHaveLength(MORE + 2);
  });

  it("has every entry of a long table once, in its order", () => {
    const { entries } = json("bases/Nebensache.json").tables[0];
    expect(entries).toHaveLength(MORE + 1);
    const name = own.tables.notes.name;
    expect(
      entries
        .slice(1)
        .map((one: { values: Record<string, unknown> }) => one.values[name]),
    ).toEqual(Array.from({ length: MORE }, (_, n) => `Zettel ${n}`));
    expect(new Set(entries.map(({ id }: { id: string }) => id)).size).toBe(
      MORE + 1,
    );
  });

  it("the import reads both files", () => {
    for (const name of ["Lesestoff", "Nebensache"]) {
      const bytes = archive.get(`bases/${name}.json`)!;
      const { rest, entries } = cutEntries(bytes);
      const structure = structureSchema.parse(parsePart(rest));
      for (const { table, start, end } of entries) {
        const entry = entrySchema.parse(parsePart(bytes.subarray(start, end)));
        expect(
          checkEntry(
            new Map(
              structure.tables[table]!.fields.map((field) => [field.id, field]),
            ),
            entry,
          ),
        ).toBeNull();
      }
    }
  });
});

describe("when the account loses a place while the export runs", () => {
  const colleague = actor("colleague");
  it.each([
    ["a base of the team", () => newTeamBase(colleague, "Verkauf")],
    ["a base it was invited to", () => newOwnBase(colleague, "Privatverkauf")],
  ])("%s, the export ends without a result", async (_, create) => {
    const base = await create();
    const invite = () =>
      addBaseMember(colleague, base, {
        userId: ids.member,
        roleId: roleId("project_viewer"),
      });
    expect(await invite()).toEqual({ status: "added" });
    const start = async () => {
      const result = await exportOwnArea(member, ws.own, {
        authenticated: async () => true,
        limit: { key: "test", places: 1 },
      });
      if (result.status !== "ok") throw new Error(result.status);
      return result.chunks;
    };
    const chunks = await start();
    expect(await removeBaseMember(colleague, base, ids.member)).toMatchObject({
      status: "removed",
    });
    await expect(Array.fromAsync(chunks)).rejects.toMatchObject({
      code: "access_lost",
    });
    // Nothing is missing for one that starts after it.
    expect((await Array.fromAsync(await start())).length).toBeGreaterThan(0);
  });
});

it("gives nobody the bases of another member, and an invited one neither", async () => {
  expect(
    await addBaseMember(member, own.bases.reading, {
      userId: ids.friend,
      roleId: roleId("project_editor"),
    }),
  ).toEqual({ status: "added" });
  expect(
    await getBaseEntry(
      actor("friend"),
      own.bases.reading,
      own.tables.books.id,
      own.entries.book,
    ),
  ).not.toBeNull();
  const names = ["Lesestoff", "Nebensache", "Bücher", "Oboenschule"];
  const ofMember = [own.bases.reading, own.bases.secrets, own.files.own];
  for (const n of ["friend", "owner", "admin", "colleague"] as const) {
    const found = await exported(actor(n));
    // The one that this account has itself, see above.
    expect(
      [...(found?.keys() ?? [])].filter((name) =>
        /^(bases|files)\//.test(name),
      ),
      n,
    ).toEqual(n === "colleague" ? ["bases/Privatverkauf.json"] : []);
    for (const [name, content] of found ?? []) {
      for (const word of [...names, ...ofMember]) {
        expect(name, n).not.toContain(word);
        expect(content.toString(), n).not.toContain(word);
      }
    }
  }
  for (const n of ["outsider", "instance"] as const) {
    expect(await exported(actor(n)), n).toBeNull();
  }
});
