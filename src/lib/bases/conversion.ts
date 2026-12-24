import { createHash, randomUUID } from "node:crypto";
import type { PoolClient } from "pg";
import type { Actor } from "@/lib/auth/actor";
import { withActingAccount } from "@/lib/db";
import {
  BASE_CONVERSIONS,
  canConvert,
  conversionPlanner,
  fieldValueText,
  PREVIEW_OPTION_NAMES,
  type ExistingOption,
} from "@/lib/fields/conversion-rules";
import {
  hasOptions,
  type BaseFieldType,
  type FieldValue,
} from "@/lib/fields/value";
import { recordChanges } from "@/lib/sync";
import { findAffectedViews, type AffectedView } from "./conversion-views";
import { refuse } from "./deletion-preview";
import {
  FIRST_FIELD_TYPES,
  namesEntries,
  recordField,
  seesTable,
  selectBaseField,
  toFieldWithFormula,
  type BaseField,
  type NumberFormat,
} from "./fields";
import { retypeField, type PlannedField } from "./formula-plan";
import {
  describeInUse,
  isInKeptFormula,
  lockFormulas,
  outdateFormulas,
  type DependentField,
} from "./formula-store";
import { MAX_FIELD_OPTIONS } from "./rules";
import { lockBase, type Refused } from "./shared";
import { entryNameSql, recordSettled } from "./trash";

/**
 * Changing the type of a field together with its values, by the rules of custom fields
 * (src/lib/fields/conversion-rules.ts). The preview and the start make the same plan, which covers every value,
 * also those of entries in the trash. The start gives the field its new type and its options at once, the
 * worker converts the values in parts, see conversion-job.ts. Until then those of the former type count
 * as not there.
 */

/** How many examples a preview has of each kind. */
export const CONVERSION_EXAMPLES = 50;
const EXAMPLE_LENGTH = 500;
/** Values per question to the database. */
const PART = 2000;

export type BaseConversionOptions = {
  total: number;
  /** The first PREVIEW_OPTION_NAMES of them. */
  names: string[];
};
export type BaseConversionPreview = {
  type: BaseFieldType;
  /** Stands for the field, its options and what depends on it, but not for its values. The start demands it. */
  state: string;
  /** The numbers include the entries in the trash, trashed ones are that part alone. */
  values: {
    total: number;
    /** Those that read the same afterwards. */
    unchanged: number;
    /** Those that read differently, such as 1.5 for 1,50. */
    changed: number;
    notConvertible: number;
    trashed: number;
    trashedNotConvertible: number;
  };
  /** Examples of what changes, each once. */
  changes: { text: string; newText: string }[];
  /** Examples of values that are lost, only of entries that are not in the trash. */
  losses: { id: string; name: string | null; text: string }[];
  newOptions: BaseConversionOptions & {
    /** Part of total that comes only from values in the trash. Everybody who sees the field sees their names. */
    trashedOnly: number;
  };
  /** Inactive options of an earlier type that are chosen again, because a value has their name. */
  reactivatedOptions: BaseConversionOptions;
  /** Options that can no longer be chosen afterwards. */
  deactivatedOptions: number;
  /** Null without a default. newText null: not convertible, the default is removed. */
  defaultValue: { text: string; newText: string | null } | null;
  /** Formulas and lookups that are not available afterwards. */
  formulas: { fields: DependentField[]; hidden: number };
  /** Saved views that would leave out something. hidden: the personal ones of others. */
  views: { items: AffectedView[]; hidden: number };
};

export type BaseConversionDenied =
  | Refused
  | { status: "same_type" }
  | { status: "already_converting" }
  /** It names the entries, which the new type cannot. */
  | { status: "invalid_first_field" }
  /** targets: what the field can be converted to. */
  | { status: "not_convertible"; targets: readonly BaseFieldType[] }
  /** The field would have more options than that. */
  | { status: "too_many_options"; limit: number };

async function convertible(
  client: PoolClient,
  tableId: string,
  fieldId: string,
  to: BaseFieldType,
) {
  const field = await selectBaseField(client, tableId, fieldId);
  if (!field) return { status: "not_found" as const };
  if (field.type !== "lookup" && field.conversion) {
    return { status: "already_converting" as const };
  }
  if (field.type === to) return { status: "same_type" as const };
  if (!canConvert(field.type, to)) {
    const targets = BASE_CONVERSIONS[field.type];
    return { status: "not_convertible" as const, targets };
  }
  if (!FIRST_FIELD_TYPES.includes(to) && (await namesEntries(client, field))) {
    return { status: "invalid_first_field" as const };
  }
  return { status: "ok" as const, field };
}
type Field = Extract<
  Awaited<ReturnType<typeof convertible>>,
  { status: "ok" }
>["field"];

const shortened = (text: string) =>
  text.length > EXAMPLE_LENGTH
    ? `${text.slice(0, EXAMPLE_LENGTH).toWellFormed()}…`
    : text;

/** What becomes of every value, of the default, the options and the formulas. */
async function makePlan(client: PoolClient, field: Field, to: BaseFieldType) {
  const { rows: options } = await client.query<ExistingOption>(
    `SELECT id, name, active FROM base_field_option WHERE field_id = $1
      ORDER BY active DESC, position, id`,
    [field.id],
  );
  const names = new Map(options.map(({ id, name }) => [id, name]));
  const planner = conversionPlanner(field.type, to, options, randomUUID);
  const convert = (value: Exclude<FieldValue, null>) => {
    const result = planner.convert(value);
    return {
      result,
      text: fieldValueText(field.type, value, names),
      newText:
        result && (result.option ?? fieldValueText(to, result.value, names)),
    };
  };
  const values = {
    total: 0,
    unchanged: 0,
    changed: 0,
    notConvertible: 0,
    trashed: 0,
    trashedNotConvertible: 0,
  };
  const changes = new Map<string, string>();
  const losses: { id: string; text: string }[] = [];
  /** Names of options that something outside of the trash stands for. */
  const seen = new Set<string>();
  const { defaultValue } = field;
  const preset = defaultValue === null ? null : convert(defaultValue);
  if (preset?.result?.option) seen.add(preset.result.option);
  let last = { revision: -1, id: "00000000-0000-0000-0000-000000000000" };
  for (;;) {
    const { rows } = await client.query<{
      id: string;
      revision: number;
      value: Exclude<FieldValue, null>;
      trashed: boolean;
    }>(
      "SELECT id, revision, value, trashed FROM app.base_conversion_values($1, $2, $3, $4)",
      [field.id, last.revision, last.id, PART],
    );
    for (const { id, value, trashed } of rows) {
      const { result, text, newText } = convert(value);
      values.total++;
      if (trashed) values.trashed++;
      if (newText === null) {
        values.notConvertible++;
        if (trashed) values.trashedNotConvertible++;
        else if (losses.length < CONVERSION_EXAMPLES) losses.push({ id, text });
      } else if (newText === text) values.unchanged++;
      else {
        values.changed++;
        if (!trashed && changes.size < CONVERSION_EXAMPLES) {
          changes.set(text, newText);
        }
      }
      if (result?.option && !trashed) seen.add(result.option);
    }
    const added = planner.options().newOptions.length;
    if (added > 0 && options.length + added > MAX_FIELD_OPTIONS) {
      return { status: "too_many_options" as const, limit: MAX_FIELD_OPTIONS };
    }
    if (rows.length < PART) break;
    last = rows.at(-1)!;
  }
  const format: NumberFormat | null =
    to === "number" ? { kind: "plain" } : null;
  const { rows: planned } = await client.query<{ field: PlannedField }>(
    "SELECT f.field FROM app.all_base_formula_fields($1, $2) f (field)",
    [field.tableId, field.id],
  );
  const fields = planned.map((row) => row.field);
  const formulas = retypeField(fields, field.id, { type: to, format });
  // Neither the preview nor a refusal tells of those in personal areas that the actor does not see.
  const concealed = new Set(
    fields.filter((one) => one.concealed).map(({ id }) => id),
  );
  const unavailable = formulas.unavailable.filter((id) => !concealed.has(id));
  const state = JSON.stringify([
    to,
    field.version,
    options,
    unavailable.sort(),
  ]);
  return {
    status: "ok" as const,
    ...planner.options(),
    state: createHash("sha256").update(state).digest("hex"),
    options,
    values,
    changes,
    losses,
    seen,
    preset,
    fields,
    formulas,
    unavailable,
  };
}

export type PreviewBaseConversionResult =
  { status: "ok"; preview: BaseConversionPreview } | BaseConversionDenied;

/** What convertBaseField would do. Needs project.manage in the base like that. Writes nothing. */
export function previewBaseConversion(
  actor: Actor,
  baseId: string,
  tableId: string,
  fieldId: string,
  to: BaseFieldType,
): Promise<PreviewBaseConversionResult> {
  return withActingAccount<PreviewBaseConversionResult>(
    actor,
    async (client) => {
      const refused = await refuse(client, baseId, tableId, "project.manage");
      if (refused) return refused;
      const found = await convertible(client, tableId, fieldId, to);
      if (found.status !== "ok") return found;
      const { field } = found;
      const plan = await makePlan(client, field, to);
      if (plan.status !== "ok") return plan;
      const { rows: named } = await client.query<{
        id: string;
        name: string | null;
      }>(
        `SELECT e.id, ${entryNameSql("e", "e.table_id")} AS name FROM base_entry e WHERE e.id = ANY ($1::uuid[])`,
        [plan.losses.map(({ id }) => id)],
      );
      const nameOf = new Map(named.map(({ id, name }) => [id, name]));
      const { fields, hidden } = await describeInUse(client, plan.unavailable);
      const listed = (options: { name: string }[]): BaseConversionOptions => ({
        total: options.length,
        names: options.slice(0, PREVIEW_OPTION_NAMES).map(({ name }) => name),
      });
      const { preset } = plan;
      return {
        status: "ok",
        preview: {
          type: to,
          state: plan.state,
          values: plan.values,
          changes: Array.from(plan.changes, ([text, newText]) => ({
            text: shortened(text),
            newText: shortened(newText),
          })),
          losses: plan.losses.map(({ id, text }) => ({
            id,
            name: nameOf.get(id) ?? null,
            text: shortened(text),
          })),
          newOptions: {
            ...listed(plan.newOptions),
            trashedOnly: plan.newOptions.filter(
              ({ name }) => !plan.seen.has(name),
            ).length,
          },
          reactivatedOptions: listed(plan.reactivatedOptions),
          deactivatedOptions: hasOptions(to)
            ? 0
            : plan.options.filter(({ active }) => active).length,
          defaultValue: preset && {
            text: shortened(preset.text),
            newText: preset.newText && shortened(preset.newText),
          },
          formulas: { fields, hidden },
          views: await findAffectedViews(client, field, to, plan),
        },
      };
    },
  );
}

export type ConvertBaseFieldResult =
  /** With the new type. Its conversion tells how far it is, null when there was no value. */
  | { status: "started"; field: BaseField }
  /** The field or what depends on it changed since the preview with this state. */
  | { status: "outdated" }
  /** More values would be lost than the call confirms, with their number. */
  | { status: "unconfirmed"; notConvertible: number }
  | BaseConversionDenied;

/**
 * Gives the field its new type and has the worker convert its values. state is that of the preview, emptied the
 * number of values that may be lost with it, those in the trash included. Fewer are fine.
 */
export function convertBaseField(
  actor: Actor,
  baseId: string,
  tableId: string,
  fieldId: string,
  input: { type: BaseFieldType; state: string; emptied?: number },
): Promise<ConvertBaseFieldResult> {
  const { type: to, state, emptied = 0 } = input;
  return withActingAccount<ConvertBaseFieldResult>(actor, async (client) => {
    await lockFormulas(client, baseId);
    // From here on nobody writes entries of the base, so the plan holds.
    const base = await lockBase(client, baseId);
    if (base.status !== "ok") return base;
    const { workspaceId } = base;
    if (!(await seesTable(client, baseId, tableId))) {
      return { status: "not_found" };
    }
    const found = await convertible(client, tableId, fieldId, to);
    if (found.status !== "ok") return found;
    const { id, tableId: table } = found.field;
    const plan = await makePlan(client, found.field, to);
    if (plan.status !== "ok") return plan;
    if (plan.state !== state) return { status: "outdated" };
    const { total, notConvertible } = plan.values;
    if (notConvertible > emptied) {
      return { status: "unconfirmed", notConvertible };
    }

    const preset = plan.preset?.result?.value ?? null;
    const { rows: options } = await client.query<{
      id: string;
      version: number;
    }>(
      `SELECT option_id AS id, now_version AS version
         FROM app.begin_base_conversion($1, $2, $3::jsonb, $4::jsonb, $5::uuid[], $6, $7)`,
      [
        id,
        to,
        preset === null ? null : JSON.stringify(preset),
        JSON.stringify(plan.newOptions),
        plan.reactivatedOptions.map((option) => option.id),
        total,
        notConvertible,
      ],
    );
    const outdates = await isInKeptFormula(client, id);
    const { writes, unfit } = plan.formulas;
    const { rows: settled } =
      writes.length + unfit.length > 0
        ? await client.query<{ id: string; baseId: string; version: number }>(
            `SELECT settled_id AS id, place_id AS "baseId", now_version AS version
               FROM app.resettle_base_formulas($1, $2::jsonb, $3::uuid[])`,
            [table, JSON.stringify(writes), unfit],
          )
        : { rows: [] };
    if (outdates) await outdateFormulas(client, [table]);
    const field = await toFieldWithFormula(
      client,
      (await selectBaseField(client, table, id))!,
    );
    await recordField(client, workspaceId, baseId, field);
    await recordChanges(
      client,
      {
        workspaceId,
        projectId: baseId,
        objectType: "base_field_option",
        kind: "upsert",
      },
      options,
    );
    await recordSettled(
      client,
      workspaceId,
      settled.filter((one) => one.id !== id),
    );
    return { status: "started", field };
  });
}
