import type { Actor } from "@/lib/auth/actor";
import {
  createBase,
  createBaseEntry,
  createBaseField,
  createBaseTable,
  createOwnBase,
  getBase,
  listBaseFields,
} from "@/lib/bases";
import { beginUpload, receiveUpload, releaseUpload } from "@/lib/files";
import { got, type Table } from "./bases-papierkorb-daten";
import { actor, admin, sql, ws } from "./persoenlicher-bereich-daten";

// What the tests of the life of a base in a personal area share: a base of the member with everything that
// can hang on one, linked with another own base, with a base of the team and with files elsewhere.

export const member = actor("member");
export const ALL = { limit: 100, after: null };

export async function newTable(
  who: Actor,
  base: string,
  name: string,
): Promise<Table> {
  const { id } = got(
    await createBaseTable(who, base, { name }),
    "created",
  ).table;
  const fields = await listBaseFields(who, base, id, ALL);
  return { base, id, name: fields!.items[0]!.id };
}
export const addField = async (
  who: Actor,
  { base, id }: Table,
  input: Parameters<typeof createBaseField>[3],
) => got(await createBaseField(who, base, id, input), "created").field;
export const addEntry = async (
  who: Actor,
  { base, id }: Table,
  values: Record<string, unknown>,
  description?: string,
) =>
  got(await createBaseEntry(who, base, id, { values, description }), "created")
    .entry.id;

export async function upload(
  who: Actor,
  target: { personalId: string } | { baseId: string },
  name: string,
  content: string,
): Promise<string> {
  const begun = await beginUpload(who, { ...target, name });
  if (begun.status !== "begun") throw new Error(begun.status);
  const received = await receiveUpload(
    begun.upload,
    (async function* () {
      yield Buffer.from(content);
    })(),
  );
  const released = await releaseUpload(who, begun.upload, received!);
  if (released.status !== "released") throw new Error(released.status);
  return released.file.id;
}

export const newOwnBase = async (who: Actor, name: string) =>
  got(await createOwnBase(who, ws.own, { name, description: name }), "created")
    .base.id;
export const newTeamBase = async (who: Actor, name: string) =>
  got(await createBase(who, ws.own, { name }), "created").base.id;

/** Everything of the member, words in it that nobody else has and that no title of something else shows. */
export async function setUpBases() {
  const reading = await newOwnBase(member, "Lesestoff");
  const secrets = await newOwnBase(member, "Nebensache");
  const shop = await newTeamBase(member, "Bestellungen");
  const area = (await getBase(member, reading))!.personalAreaId!;
  const books = await newTable(member, reading, "Bücher");
  const notes = await newTable(member, secrets, "Zettel");
  const orders = await newTable(member, shop, "Bestellung");

  const price = await addField(member, books, {
    name: "Preis",
    type: "number",
    format: { kind: "currency", currency: "EUR" },
  });
  const twice = await addField(member, books, {
    name: "Doppelt",
    type: "formula",
    formula: { stored: `{#${price.id}} * 2` },
  });
  const reader = await addField(member, books, {
    name: "Leser",
    type: "person",
  });
  const covers = await addField(member, books, { name: "Bild", type: "file" });
  // Into another personal base, with a field there for the other side.
  const toNotes = await addField(member, books, {
    name: "Zettel",
    type: "link",
    link: {
      kind: "entry",
      tableId: notes.id,
      multiple: true,
      otherSide: { name: "Buch", multiple: true },
    },
  });
  const fromNotes = await addField(member, books, {
    name: "Notizen",
    type: "lookup",
    lookup: {
      linkFieldId: toNotes.id,
      aggregation: "list",
      fieldId: notes.name,
    },
  });
  const sequel = await addField(member, books, {
    name: "Folgt auf",
    type: "link",
    link: { kind: "entry", tableId: books.id, multiple: false },
  });
  const toBooks = await addField(member, orders, {
    name: "Buch",
    type: "link",
    link: { kind: "entry", tableId: books.id, multiple: true },
  });
  const cost = await addField(member, orders, {
    name: "Kosten",
    type: "lookup",
    lookup: { linkFieldId: toBooks.id, aggregation: "sum", fieldId: price.id },
  });

  const own = await upload(
    member,
    { baseId: reading },
    "Umschlag.txt",
    "Deckel",
  );
  const elsewhere = await upload(
    member,
    { personalId: area },
    "Foto.txt",
    "Bild",
  );
  const note = await addEntry(member, notes, {
    [notes.name]: "Fagottgeheimnis",
  });
  const first = await addEntry(member, books, {
    [books.name]: "Oboenbuch",
    [price.id]: 12.5,
  });
  const book = await addEntry(
    member,
    books,
    {
      [books.name]: "Oboenschule",
      [price.id]: 20,
      [reader.id]: member.accountId,
      [covers.id]: [own, elsewhere],
      [toNotes.id]: [note],
      [sequel.id]: [first],
    },
    "Klarinettenwort",
  );
  const order = await addEntry(member, orders, {
    [orders.name]: "Auftrag 1",
    [toBooks.id]: [first, book],
  });
  return {
    bases: { reading, secrets, shop },
    area,
    tables: { books, notes, orders },
    fields: {
      price: price.id,
      twice: twice.id,
      reader: reader.id,
      covers: covers.id,
      toNotes: toNotes.id,
      back: toNotes.link!.target!.fieldId!,
      fromNotes: fromNotes.id,
      sequel: sequel.id,
      toBooks: toBooks.id,
      cost: cost.id,
    },
    entries: { note, first, book, order },
    files: { own, elsewhere },
  };
}
export type OwnBases = Awaited<ReturnType<typeof setUpBases>>;

/** What the database stores of a base, but for what handing it over changes. */
export const stored = (base: string) =>
  JSON.parse(
    sql(`SELECT json_object_agg(x.name, x.rows) FROM (
  SELECT 'base' AS name, (SELECT json_agg(to_jsonb(b) - 'version' - 'updated_at') FROM app.base b WHERE b.id = '${base}') AS rows
  ${(
    [
      "base_table_with_trash",
      "base_field_with_trash",
      "base_field_option",
      "base_link_with_trash",
      "base_lookup_with_trash",
      "base_formula_with_trash",
      "base_view",
      "base_entry_with_trash",
      "base_entry_description",
      "base_entry_link_with_trash",
      "base_entry_file",
      "base_comment",
    ] as const
  )
    .map(
      (table) =>
        `UNION ALL SELECT '${table}', (SELECT json_agg(to_jsonb(t) ORDER BY t::text) FROM app.${table} t WHERE t.base_id = '${base}')`,
    )
    .join("\n  ")}
  UNION ALL SELECT 'file', (SELECT json_agg(to_jsonb(f) ORDER BY f.id) FROM app.file f WHERE f.place_id = '${base}')) x`),
  ) as Record<string, unknown>;

/** With a second factor, which some operations ask for. */
export const secured = (...accounts: string[]) => {
  const list = accounts.map((id) => `'${id}'`).join(",");
  return admin(`INSERT INTO app.auth_two_factor (secret, backup_codes, user_id, verified)
  SELECT 's', 'b', id, true FROM app.auth_user WHERE id IN (${list});
UPDATE app.auth_user SET two_factor_enabled = true WHERE id IN (${list});`);
};
export const countOf = (table: string, condition: string) =>
  Number(sql(`SELECT count(*) FROM app.${table} t WHERE ${condition}`));
