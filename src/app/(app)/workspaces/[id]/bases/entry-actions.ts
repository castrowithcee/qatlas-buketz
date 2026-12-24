"use server";

import { headers } from "next/headers";
import { readFieldValue } from "@/app/_ui/field-value";
import type { SaveAnswer } from "@/app/_ui/use-save";
import { getSessionActor } from "@/lib/auth/access";
import {
  changeBaseEntry,
  createBaseEntry,
  getBase,
  getBaseEntry,
  getBaseField,
  listBaseFields,
  type BaseEntry,
  type BaseField,
  type WriteBaseEntryResult,
} from "@/lib/bases";
import {
  EMAIL_VALUE_MAX_LENGTH,
  LONG_TEXT_VALUE_MAX_LENGTH,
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

const text = (form: FormData, name: string) => String(form.get(name) ?? "");

const ATTEMPTS = 5;
const KEEP = "Kopiere deine Eingabe, wenn du sie noch brauchst.";
const SIGNED_OUT =
  "Du bist nicht mehr angemeldet. Melde dich in einem neuen Tab an und sende deine Eingabe dann erneut.";
/** The same for what does not exist and what the account does not see. */
const GONE = `Diesen Eintrag gibt es hier nicht mehr. ${KEEP}`;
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
  single_select: "Diese Option gibt es nicht mehr. Wähle eine andere.",
  multi_select: "Eine dieser Optionen gibt es nicht mehr. Prüfe die Auswahl.",
  person: "Diese Person gehört nicht mehr zum Workspace. Wähle eine andere.",
};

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
      const expected = entered[id]?.some((one) => one.trim() !== "")
        ? EXPECTED[field.type]
        : "Dieses Feld ist Pflicht und darf nicht leer sein.";
      return `„${field.name}“: ${expected ?? "Dieser Wert passt nicht."}`;
    }
    default:
      return GONE;
  }
}

/** The ids of the form. Whether the table belongs to the base and so on, the operations check. */
async function target(form: FormData) {
  const who = await getSessionActor(await headers());
  if (!who) return SIGNED_OUT;
  const baseId = text(form, "baseId");
  const base = await getBase(who, baseId);
  if (base?.workspaceId !== text(form, "workspaceId")) return GONE;
  return { who, baseId, tableId: text(form, "tableId") };
}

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
  const { who, baseId, tableId } = found;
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
    values: Object.fromEntries(
      Object.entries(entered).map(([id, texts]) => {
        const type = page.items.find((field) => field.id === id)?.type;
        // The operation refuses what is no field of this table.
        return [id, type ? readFieldValue(type, texts) : null];
      }),
    ),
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
