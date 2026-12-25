"use server";

import { randomUUID } from "node:crypto";
import { z } from "zod";
import { readFieldValue } from "@/app/_ui/field-value";
import type { SaveAnswer } from "@/app/_ui/use-save";
import {
  changeBaseEntry,
  createBaseEntry,
  duplicateBaseEntry,
  getBaseEntry,
  getBaseField,
  listBaseFields,
  MAX_WRITTEN_ENTRIES,
  writeBaseEntries,
  type BaseEntry,
  type BaseField,
  type WriteBaseEntryResult,
} from "@/lib/bases";
import {
  EMAIL_VALUE_MAX_LENGTH,
  LONG_TEXT_VALUE_MAX_LENGTH,
  MAX_ENTRY_FILES,
  TEXT_VALUE_MAX_LENGTH,
  URL_VALUE_MAX_LENGTH,
  type BaseFieldType,
} from "@/lib/fields/value";
import {
  readTexts,
  sameTexts,
  textsOf,
  type Texts,
} from "./[baseId]/tabellen/[tableId]/entry-text";
import {
  entrySchema,
  GONE,
  KEEP,
  NO_ENTRY,
  placeSchema,
  targetAt,
  whyNot,
  type EntryTarget,
  type Place,
} from "./entry-target";

const text = (form: FormData, name: string) => String(form.get(name) ?? "");

const ATTEMPTS = 5;
const NO_FIELD = `Dieses Feld lässt sich hier nicht ändern. ${KEEP}`;

const atMost = (length: number) =>
  `Hier sind höchstens ${length.toLocaleString("de-DE")} Zeichen möglich.`;
const EXPECTED: Partial<Record<BaseFieldType, string>> = {
  text: atMost(TEXT_VALUE_MAX_LENGTH),
  long_text: atMost(LONG_TEXT_VALUE_MAX_LENGTH),
  url: `Eine Adresse beginnt mit https:// oder http:// und hat höchstens ${URL_VALUE_MAX_LENGTH.toLocaleString("de-DE")} Zeichen.`,
  email: `Das ist keine E-Mail-Adresse mit höchstens ${EMAIL_VALUE_MAX_LENGTH} Zeichen.`,
  number: "Das ist keine Zahl.",
  date: "Dieses Datum gibt es nicht.",
  file: `Hier sind höchstens ${MAX_ENTRY_FILES} Dateien möglich, auch verborgene und solche im Papierkorb zählen. Wählen kannst du nur Dateien, die du sehen darfst.`,
  single_select: "Diese Option gibt es nicht mehr. Wähle eine andere.",
  multi_select: "Eine dieser Optionen gibt es nicht mehr. Prüfe die Auswahl.",
  person: "Diese Person gehört nicht mehr zum Workspace. Wähle eine andere.",
};

/** Why a value cannot be stored. */
function valueReason(type: BaseFieldType, texts: string[] = []): string {
  const expected = texts.some((one) => one.trim() !== "")
    ? EXPECTED[type]
    : "Dieses Feld ist Pflicht und darf nicht leer sein.";
  return expected ?? "Dieser Wert passt nicht.";
}

/** What was entered as the operations take it. They refuse what is no field of the table. */
const readValues = (fields: Pick<BaseField, "id" | "type">[], entered: Texts) =>
  Object.fromEntries(
    Object.entries(entered).map(([id, texts]) => {
      const type = fields.find((field) => field.id === id)?.type;
      return [id, type ? readFieldValue(type, texts) : null];
    }),
  );

/** Why nothing was written, for the person who entered the value. */
function refusal(
  result: Exclude<WriteBaseEntryResult, { entry: BaseEntry }>,
  fields: Pick<BaseField, "id" | "name" | "type">[],
  entered: Texts,
): string {
  switch (result.status) {
    case "forbidden":
      return `Dafür fehlt dir die Berechtigung. ${KEEP}`;
    case "archived":
      return `Die Base ist archiviert. ${KEEP}`;
    case "invalid_value": {
      const id = result.fieldId.toLowerCase();
      const field = fields.find((one) => one.id === id);
      if (!field) return NO_FIELD;
      return `„${field.name}“: ${valueReason(field.type, entered[id])}`;
    }
    default:
      return GONE;
  }
}

const target = (form: FormData) =>
  targetAt({
    workspaceId: text(form, "workspaceId"),
    baseId: text(form, "baseId"),
    tableId: text(form, "tableId"),
  });

/**
 * Changes one value of an entry. The basis is the value the person saw: while the entry still holds
 * it, changes of its other values are no conflict. The version of that check goes along with the
 * change, so nothing can come in between. The page that shows the entry brings itself up to date.
 */
export async function saveEntryValueAction(
  _previous: unknown,
  form: FormData,
): Promise<SaveAnswer<Texts> & { entry?: BaseEntry }> {
  const refused = (message: string, current?: Texts) =>
    ({ status: "refused", message, current }) as const;
  const found = await target(form);
  if (typeof found === "string") return refused(found);
  const { baseId, tableId } = found;
  // One operation in the history, whatever rounds it takes.
  const who = { ...found.who, operationId: randomUUID() };
  const entryId = text(form, "entryId");
  const field = await getBaseField(
    who,
    baseId,
    tableId,
    text(form, "fieldId").toLowerCase(),
  );
  if (!field) return refused(NO_FIELD);
  const { id } = field;
  const entered = readTexts(form, "value")[id] ?? [];
  const base = readTexts(form, "base")[id] ?? [];
  for (let attempt = 0; attempt < ATTEMPTS; attempt++) {
    const entry = await getBaseEntry(who, baseId, tableId, entryId);
    if (!entry) return refused(GONE);
    const current = textsOf(entry.values[id]);
    if (!sameTexts(current, base) && !sameTexts(current, entered)) {
      return refused(
        `„${field.name}“ wurde inzwischen geändert. Deine Eingabe ist noch da, aber nicht gespeichert. Wähle, was gelten soll.`,
        { [id]: current },
      );
    }
    // Also when nothing changes, so that the right to do so is always asked for.
    const result = await changeBaseEntry(who, baseId, tableId, entryId, {
      version: entry.version,
      values: { [id]: readFieldValue(field.type, entered) },
    });
    if ("entry" in result) {
      return {
        status: "saved",
        value: { [id]: textsOf(result.entry.values[id]) },
        version: result.entry.version,
        entry: result.entry,
      };
    }
    if (result.status === "version_conflict") continue;
    return refused(refusal(result, [field], { [id]: entered }));
  }
  return refused(
    "Der Eintrag wird gerade mehrfach geändert. Deine Eingabe ist noch da, sende sie erneut.",
  );
}

export type CreatedEntry =
  | { status: "created"; entry: BaseEntry }
  | {
      status: "refused";
      message: string;
      /** The field that keeps the entry from being created. */
      fieldId?: string;
    };

/** Adds an entry behind all others. A field that is not named gets its default. */
export async function createEntryAction(
  _previous: unknown,
  form: FormData,
): Promise<CreatedEntry> {
  const found = await target(form);
  if (typeof found === "string") return { status: "refused", message: found };
  const { who, baseId, tableId } = found;
  const page = await listBaseFields(who, baseId, tableId, {
    limit: 500,
    after: null,
  });
  if (!page) return { status: "refused", message: GONE };
  const entered = readTexts(form, "values");
  const result = await createBaseEntry(who, baseId, tableId, {
    values: readValues(page.items, entered),
  });
  if (!("entry" in result)) {
    return {
      status: "refused",
      message: refusal(result, page.items, entered),
      fieldId: result.status === "invalid_value" ? result.fieldId : undefined,
    };
  }
  return { status: "created", entry: result.entry };
}

const moveSchema = z.object({
  version: z.number().int(),
  values: z.record(z.string().toLowerCase(), z.array(z.string())),
  after: z.string().nullable().optional(),
});
/** Values that come with the new place, by field id, and what the entry then stands directly behind. */
export type EntryMove = z.infer<typeof moveSchema>;
export type EntryMoved =
  | {
      status: "moved";
      entry: BaseEntry;
      /** What it stood behind before, null for the front. Undefined without `after`. */
      behind?: string | null;
    }
  | { status: "refused"; message: string };

/** Changes values of an entry and its place in the table in one step: either all of it or nothing. */
export async function moveEntryAction(
  entry: EntryTarget,
  move: EntryMove,
): Promise<EntryMoved> {
  const refused = (message: string) =>
    ({ status: "refused", message }) as const;
  const at = entrySchema.safeParse(entry);
  const asked = moveSchema.safeParse(move);
  if (!at.success || !asked.success) return refused(NO_ENTRY);
  const found = await targetAt(at.data);
  if (typeof found === "string") return refused(found);
  const { who, baseId, tableId } = found;
  const page = await listBaseFields(who, baseId, tableId, {
    limit: 500,
    after: null,
  });
  if (!page) return refused(NO_ENTRY);
  const { version, values, after } = asked.data;
  const result = await changeBaseEntry(who, baseId, tableId, at.data.entryId, {
    version,
    values: readValues(page.items, values),
    after,
  });
  if ("entry" in result) {
    return { status: "moved", entry: result.entry, behind: result.behind };
  }
  switch (result.status) {
    case "version_conflict":
      return refused(CHANGED);
    case "invalid_after":
      return refused(
        "Die Stelle gibt es nicht mehr. Prüfe den Stand und versuche es erneut.",
      );
    case "invalid_value":
      return refused(refusal(result, page.items, values));
    default:
      return refused(whyNot(result.status));
  }
}

/** Adds a copy of an entry behind it. */
export async function duplicateEntryAction(
  entry: EntryTarget,
): Promise<CreatedEntry> {
  const refused = (message: string) =>
    ({ status: "refused", message }) as const;
  const at = entrySchema.safeParse(entry);
  if (!at.success) return refused(NO_ENTRY);
  const found = await targetAt(at.data);
  if (typeof found === "string") return refused(found);
  const { who, baseId, tableId } = found;
  const result = await duplicateBaseEntry(who, {
    baseId,
    tableId,
    entryId: at.data.entryId,
  });
  if ("entry" in result) return { status: "created", entry: result.entry };
  return refused(
    result.status === "invalid_value"
      ? "Der Eintrag lässt sich nicht duplizieren, weil einer seiner Werte nicht mehr passt."
      : whyNot(result.status),
  );
}

const writesSchema = z
  .array(
    z.object({
      id: z.string().optional(),
      version: z.number().int().optional(),
      values: z.record(z.string().toLowerCase(), z.array(z.string())),
    }),
  )
  .max(MAX_WRITTEN_ENTRIES);

/** One entry of a paste or of a change of many, a new one without an id. */
export type EntryWrite = z.infer<typeof writesSchema>[number];
export type EntryWriteResult = {
  /** Undefined when nothing of it was written. */
  version?: number;
  /** Why the entry as a whole was not written. */
  reason?: string;
  /** Values that were left out, the others are written. */
  refused: { fieldId: string; reason: string }[];
};
export type EntriesWritten =
  | { status: "refused"; message: string }
  | { status: "written"; results: EntryWriteResult[] };

const CHANGED =
  "Hier wurde inzwischen etwas anderes gespeichert. Prüfe den Stand und versuche es erneut.";

/**
 * Changes and adds up to MAX_WRITTEN_ENTRIES entries. The operation refuses an entry for one wrong
 * value; here the others of that entry are written without it.
 */
export async function writeEntriesAction(
  place: Place,
  writes: EntryWrite[],
): Promise<EntriesWritten> {
  const refused = (message: string) =>
    ({ status: "refused", message }) as const;
  const at = placeSchema.safeParse(place);
  const asked = writesSchema.safeParse(writes);
  if (!at.success || !asked.success) {
    return refused(
      `Diese Änderung ist nicht möglich. Es gehen höchstens ${MAX_WRITTEN_ENTRIES.toLocaleString("de-DE")} Einträge auf einmal.`,
    );
  }
  const found = await targetAt(at.data);
  if (typeof found === "string") return refused(found);
  const { who, baseId, tableId } = found;
  const page = await listBaseFields(who, baseId, tableId, {
    limit: 500,
    after: null,
  });
  if (!page) return refused(GONE);
  const typeOf = new Map(page.items.map(({ id, type }) => [id, type]));
  const results = asked.data.map((): EntryWriteResult => ({ refused: [] }));
  let open = asked.data.map((write, index) => ({ index, write }));
  // Each round leaves out at least one value of every entry that is still open.
  while (open.length > 0) {
    const answer = await writeBaseEntries(
      who,
      baseId,
      tableId,
      open.map(({ write: { id, version = 0, values } }) => {
        const read = Object.fromEntries(
          Object.entries(values).map(([fieldId, texts]) => {
            const type = typeOf.get(fieldId);
            // The operation refuses what is no field of this table.
            return [fieldId, type ? readFieldValue(type, texts) : null];
          }),
        );
        return id === undefined
          ? { values: read }
          : { id, version, values: read };
      }),
    );
    if (answer.status !== "written") {
      const message = refusal(answer, page.items, {});
      if (open.length === results.length) return refused(message);
      // The right ended in between.
      for (const { index } of open) results[index]!.reason = message;
      break;
    }
    const again: typeof open = [];
    answer.results.forEach((result, n) => {
      const { index, write } = open[n]!;
      const mine = results[index]!;
      if ("id" in result) {
        mine.version = result.version;
      } else if (result.status !== "invalid_value") {
        mine.reason =
          result.status === "version_conflict"
            ? CHANGED
            : "Diesen Eintrag gibt es hier nicht mehr.";
      } else {
        const fieldId = result.fieldId.toLowerCase();
        const field = page.items.find(({ id }) => id === fieldId);
        const { [fieldId]: texts, ...values } = write.values;
        if (!texts) {
          mine.reason = `„${field?.name}“ ist Pflicht und braucht einen Wert.`;
          return;
        }
        mine.refused.push({
          fieldId,
          reason: field
            ? valueReason(field.type, texts)
            : "Dieses Feld gibt es hier nicht mehr.",
        });
        if (Object.keys(values).length > 0) {
          again.push({ index, write: { ...write, values } });
        }
      }
    });
    open = again;
  }
  return { status: "written", results };
}
