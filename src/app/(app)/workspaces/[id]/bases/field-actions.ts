"use server";

import { refresh } from "next/cache";
import { z } from "zod";
import type { FieldFormState } from "@/app/_ui/field-admin";
import { actor, answer, choice, field } from "@/app/_ui/field-actions";
import {
  BASE_DESCRIPTION_MAX_LENGTH,
  changeBaseField,
  changeBaseFieldOption,
  createBaseField,
  createBaseFieldOption,
  getBase,
  getBaseField,
  listBaseFields,
  type BaseFieldChange,
  type NumberFormat,
} from "@/lib/bases";
import { COLORS, ENTRY_NAME_MAX_LENGTH } from "@/lib/catalogs/rules";
import {
  BASE_FIELD_TYPES,
  type BaseFieldType,
  type FieldValue,
} from "@/lib/fields/value";
import { MAX_STORED_LENGTH, type FormulaError } from "@/lib/formulas";

export type BaseFieldState = {
  tone: "info" | "error";
  message: string;
  /** Of the created field, so that its options can be kept at once. */
  fieldId?: string;
  /** What the next change is based on after somebody else changed the field. */
  version?: number;
} | null;

const FORBIDDEN = "Dafür fehlt dir die Berechtigung.";
const REFUSALS = {
  // The same for what does not exist and what the account does not see.
  not_found: "Dieses Feld gibt es hier nicht.",
  forbidden: FORBIDDEN,
  archived: "Die Base ist archiviert.",
  invalid_name: `Der Name ist leer oder länger als ${ENTRY_NAME_MAX_LENGTH} Zeichen.`,
  invalid_description: `Die Beschreibung ist länger als ${BASE_DESCRIPTION_MAX_LENGTH} Zeichen.`,
  invalid_label: "Die Beschriftung ist leer oder länger als 50 Zeichen.",
  invalid_format: "Die Währung braucht drei Großbuchstaben, etwa EUR.",
  invalid_default: "Der Standardwert passt nicht zum Typ.",
  computed_type: "Dieser Typ kennt weder Pflicht noch Standardwert.",
  link_type: "Dieser Typ kennt weder Pflicht noch Standardwert.",
  invalid_after: "Diese Stelle gibt es nicht mehr. Versuche es erneut.",
  invalid_first_field:
    "Vorn steht der Name eines Eintrags. Dafür eignet sich dieser Typ nicht.",
  version_conflict:
    "Das Feld wurde inzwischen geändert. Prüfe den Stand und versuche es erneut.",
  no_options: "Dieses Feld hat keine Optionen.",
  formula_in_use:
    "Eine Formel oder ein Wert aus Verknüpfung nutzt dieses Feld und passt nicht zu dieser Änderung.",
  unfit_format:
    "Die Formel ergibt keine Zahl. Nimm das Zahlenformat zurück oder ändere die Formel.",
} as const;
const refusal = (status: string): string =>
  REFUSALS[status as keyof typeof REFUSALS] ?? FORBIDDEN;

/** Links, what is read through them and formulas are not created here. */
const CREATABLE = BASE_FIELD_TYPES.filter(
  (type) => type !== "link" && type !== "lookup" && type !== "formula",
);

/** The ids of a place; whether the table belongs to the base and so on, the operations check. */
async function targetOf(place: {
  workspaceId: string;
  baseId: string;
  tableId: string;
}) {
  const who = await actor();
  const base = await getBase(who, place.baseId);
  if (base?.workspaceId !== place.workspaceId) return null;
  return { who, baseId: place.baseId, tableId: place.tableId };
}

const target = (form: FormData) =>
  targetOf({
    workspaceId: field(form, "workspaceId"),
    baseId: field(form, "baseId"),
    tableId: field(form, "tableId"),
  });

/** The default as its type takes it; null for an empty input. */
function defaultOf(type: BaseFieldType, form: FormData): FieldValue {
  if (type === "multi_select") {
    const ids = form.getAll("default").map(String);
    return ids.length === 0 ? null : ids;
  }
  const text = field(form, "default").replace(/\r\n/g, "\n");
  if (text === "") return null;
  if (type === "number") return Number(text);
  if (type === "checkbox") return text === "true";
  return text;
}

function formatOf(form: FormData): NumberFormat {
  const kind = choice(form, "format", ["plain", "percent", "currency"]);
  return kind === "currency"
    ? { kind, currency: field(form, "currency").trim().toUpperCase() }
    : { kind };
}

export async function createBaseFieldAction(
  _previous: BaseFieldState,
  form: FormData,
): Promise<BaseFieldState> {
  const found = await target(form);
  if (!found) return { tone: "error", message: REFUSALS.not_found };
  const type = choice(form, "type", CREATABLE);
  const result = await createBaseField(found.who, found.baseId, found.tableId, {
    name: field(form, "name"),
    description: field(form, "description").replace(/\r\n/g, "\n"),
    type,
    format: type === "number" ? formatOf(form) : null,
    // Without one the operation takes the name.
    label:
      type === "button" ? field(form, "label").trim() || undefined : undefined,
    required: field(form, "required") === "true",
    defaultValue: defaultOf(type, form),
  });
  if (result.status !== "created") {
    return { tone: "error", message: refusal(result.status) };
  }
  const after = field(form, "after");
  if (after) {
    // Where that place is gone it stays behind all others.
    await changeBaseField(
      found.who,
      found.baseId,
      found.tableId,
      result.field.id,
      { version: result.field.version, after },
    );
  }
  refresh();
  return {
    tone: "info",
    message: `„${result.field.name}“ angelegt.`,
    fieldId: result.field.id,
  };
}

/**
 * What is done to one field, by `command`: save what is sent of name, description, format, required
 * and default, or move it up, down or directly behind `after`, "" for the front.
 */
export async function changeBaseFieldAction(
  _previous: BaseFieldState,
  form: FormData,
): Promise<BaseFieldState> {
  const found = await target(form);
  if (!found) return { tone: "error", message: REFUSALS.not_found };
  const { who, baseId, tableId } = found;
  const fieldId = field(form, "fieldId");
  const command = field(form, "command");
  const change: BaseFieldChange = { version: Number(field(form, "version")) };
  if (command === "up" || command === "down") {
    const page = await listBaseFields(who, baseId, tableId, {
      limit: 500,
      after: null,
    });
    const fields = page?.items ?? [];
    const at = fields.findIndex(({ id }) => id === fieldId);
    if (at < 0) return { tone: "error", message: REFUSALS.not_found };
    const last = command === "up" ? 0 : fields.length - 1;
    if (at === last) return null;
    change.after =
      command === "up" ? (fields[at - 2]?.id ?? null) : fields[at + 1]!.id;
  } else if (command === "move") {
    change.after = field(form, "after") || null;
  } else {
    if (form.has("name")) change.name = field(form, "name");
    if (form.has("description")) {
      change.description = field(form, "description").replace(/\r\n/g, "\n");
    }
    if (form.has("format")) change.format = formatOf(form);
    if (form.has("label")) change.label = field(form, "label");
    if (form.has("required")) {
      change.required = field(form, "required") === "true";
    }
    if (form.has("setDefault")) {
      const before = await getBaseField(who, baseId, tableId, fieldId);
      if (!before) return { tone: "error", message: REFUSALS.not_found };
      change.defaultValue = defaultOf(before.type, form);
    }
  }
  const result = await changeBaseField(who, baseId, tableId, fieldId, change);
  if (result.status === "changed") {
    refresh();
    return { tone: "info", message: "Gespeichert." };
  }
  if (result.status !== "version_conflict") {
    return { tone: "error", message: refusal(result.status) };
  }
  refresh();
  const now = await getBaseField(who, baseId, tableId, fieldId);
  return {
    tone: "error",
    message:
      REFUSALS.version_conflict +
      (now ? ` Gespeichert ist jetzt der Name „${now.name}“.` : ""),
    version: now?.version,
  };
}

const formulaFieldSchema = z.object({
  /** Missing for a new field, which `after` places. */
  field: z.object({ id: z.string(), version: z.number() }).optional(),
  after: z.string().optional(),
  name: z.string().optional(),
  description: z.string().optional(),
  stored: z.string().max(MAX_STORED_LENGTH).optional(),
  format: z
    .discriminatedUnion("kind", [
      z.object({ kind: z.enum(["plain", "percent"]) }),
      z.object({ kind: z.literal("currency"), currency: z.string() }),
    ])
    .nullable()
    .optional(),
});
export type FormulaFieldInput = z.input<typeof formulaFieldSchema>;

export type FormulaFieldState =
  | { status: "saved"; fieldId: string }
  | {
      status: "refused";
      /** With a place it is about the stored formula that was sent. */
      refusal: FormulaError | { message: string };
      /** What the next change is based on after somebody else changed the field. */
      version?: number;
    };

/** Creates a field of type formula, or changes what is sent of one. */
export async function saveFormulaFieldAction(
  place: { workspaceId: string; baseId: string; tableId: string },
  input: FormulaFieldInput,
): Promise<FormulaFieldState> {
  const refused = (message: string, version?: number) =>
    ({ status: "refused", refusal: { message }, version }) as const;
  const parsed = formulaFieldSchema.safeParse(input);
  const found = parsed.success && (await targetOf(place));
  if (!found) return refused(REFUSALS.not_found);
  const { who, baseId, tableId } = found;
  const { field: edited, after, name, stored, format } = parsed.data!;
  const description = parsed.data!.description?.replace(/\r\n/g, "\n");
  const formula = stored === undefined ? undefined : { stored };
  const result = edited
    ? await changeBaseField(who, baseId, tableId, edited.id, {
        version: edited.version,
        name,
        description,
        formula,
        format,
      })
    : await createBaseField(who, baseId, tableId, {
        name: name ?? "",
        description,
        type: "formula",
        format,
        formula,
      });
  if (result.status === "invalid_formula") {
    return { status: "refused", refusal: result.errors[0]! };
  }
  if (result.status === "version_conflict") {
    refresh();
    const now = await getBaseField(who, baseId, tableId, edited!.id);
    return refused(REFUSALS.version_conflict, now?.version);
  }
  if (result.status !== "created" && result.status !== "changed") {
    return refused(refusal(result.status));
  }
  if (!edited && after) {
    // Where that place is gone it stays behind all others.
    await changeBaseField(who, baseId, tableId, result.field.id, {
      version: result.field.version,
      after,
    });
  }
  refresh();
  return { status: "saved", fieldId: result.field.id };
}

export async function createBaseOptionAction(
  previous: FieldFormState,
  form: FormData,
): Promise<FieldFormState> {
  const entered = {
    name: field(form, "name"),
    color: choice(form, "color", COLORS),
  };
  const found = await target(form);
  const result = found
    ? await createBaseFieldOption(
        found.who,
        found.baseId,
        found.tableId,
        field(form, "fieldId"),
        entered,
      )
    : ({ status: "not_found" } as const);
  if (result.status !== "created") {
    return answer(previous, "error", refusal(result.status), entered);
  }
  refresh();
  return answer(previous, "info", `„${result.option.name}“ angelegt.`);
}

/** Saves name and color, or does what the pressed button or the drop says. */
export async function changeBaseOptionAction(
  previous: FieldFormState,
  form: FormData,
): Promise<FieldFormState> {
  const intent = form.get("intent");
  const change: { name?: string; color?: (typeof COLORS)[number] } & {
    active?: boolean;
    after?: string | null;
  } = {};
  if (intent === "up") change.after = field(form, "upAfter") || null;
  else if (intent === "down") change.after = field(form, "downAfter");
  else if (intent === "move") change.after = field(form, "after") || null;
  else if (intent === "deactivate") change.active = false;
  else if (intent === "activate") change.active = true;
  else {
    change.name = field(form, "name");
    change.color = choice(form, "color", COLORS);
  }
  const found = await target(form);
  const result = found
    ? await changeBaseFieldOption(
        found.who,
        found.baseId,
        found.tableId,
        field(form, "fieldId"),
        field(form, "optionId"),
        { ...change, version: Number(field(form, "version")) },
      )
    : ({ status: "not_found" } as const);
  if (result.status === "changed") {
    refresh();
    return answer(previous, "info", "Gespeichert.");
  }
  if (result.status === "version_conflict") refresh();
  // Only what was changed, so that the rest follows the current state.
  const edited = (name: "name" | "color", base: string) =>
    form.has(name) && field(form, name) !== field(form, base)
      ? field(form, name)
      : undefined;
  return answer(previous, "error", refusal(result.status), {
    name: edited("name", "baseName"),
    color: edited("color", "baseColor") as (typeof COLORS)[number] | undefined,
  });
}
