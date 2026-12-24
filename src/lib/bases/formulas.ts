import type { Actor } from "@/lib/auth/actor";
import { withActingAccount } from "@/lib/db";
import type { FormulaError, FormulaType } from "@/lib/formulas";
import type { PoolClient } from "pg";
import { UUID, type BaseEntryValues } from "./entry";
import { clientHasPlacePermission } from "@/lib/permissions";
import { seesTable, selectBaseField, type NumberFormat } from "./fields";
import { calculateForEntries } from "./formula-live";
import type { PlannedField } from "./formula-plan";
import { TOO_LONG, type BaseEntryFormula } from "./formula-results";
import {
  DEPENDENT_COLUMNS,
  DEPENDENT_TABLES,
  planFormula,
  type DependentField,
  type FormulaInUse,
  type FormulaText,
} from "./formula-store";

/** Trying a formula without saving it, and which formulas use a field. */

/** What a formula results in at one entry, as a field with it would show it. */
export type FormulaPreview =
  | { status: "value"; value: BaseEntryValues[string] }
  | { status: "empty" }
  | Exclude<BaseEntryFormula, { status: "not_calculated" }>;

export type CheckBaseFormulaResult =
  | {
      status: "checked";
      /** Empty when it could be saved as far as it itself is concerned. */
      errors: FormulaError[];
      /** What reads the field and would no longer work, null without any. */
      inUse: Pick<FormulaInUse, "fields" | "hidden"> | null;
      /** Null with errors, and when it depends on something that the actor may not see. */
      result: FormulaType | null;
      /** Null without an entry to try it at, and when the formula could not be saved. */
      preview: FormulaPreview | null;
    }
  | { status: "not_found" | "forbidden" | "no_entry" };

/**
 * Checks a formula for a new field of the table or in the place of that of fieldId, exactly like saving
 * it. Without a format it is checked with that of the field. With an entry of the table it is also calculated
 * there. Needs project.manage in the base, which may be archived.
 */
export function checkBaseFormula(
  actor: Actor,
  baseId: string,
  tableId: string,
  input: {
    formula: FormulaText;
    fieldId?: string | null;
    format?: NumberFormat | null;
    entryId?: string | null;
  },
): Promise<CheckBaseFormulaResult> {
  return withActingAccount<CheckBaseFormulaResult>(actor, async (client) => {
    if (!(await seesTable(client, baseId, tableId))) {
      return { status: "not_found" };
    }
    if (
      !(await clientHasPlacePermission(
        client,
        "base",
        baseId,
        "project.manage",
      ))
    ) {
      return { status: "forbidden" };
    }
    const field = input.fieldId
      ? await selectBaseField(client, tableId, input.fieldId)
      : undefined;
    if (field === null || (field && field.type !== "formula")) {
      return { status: "not_found" };
    }
    const { entryId = null } = input;
    if (entryId !== null && !(await hasEntry(client, tableId, entryId))) {
      return { status: "no_entry" };
    }
    const plan = await planFormula(
      client,
      { baseId, tableId, formula: input.formula },
      {
        id: field?.id ?? null,
        format:
          input.format === undefined ? (field?.format ?? null) : input.format,
      },
    );
    switch (plan.status) {
      case "invalid_formula":
        return {
          status: "checked",
          errors: plan.errors,
          inUse: null,
          result: null,
          preview: null,
        };
      case "unfit_format": {
        const { formula } = input;
        const { length } =
          typeof formula === "string" ? formula : formula.stored;
        return {
          status: "checked",
          errors: [
            {
              code: "unfit_format",
              start: 0,
              end: length,
              message:
                "Die Formel ergibt keine Zahl. Nimm das Zahlenformat zurück oder ändere die Formel",
            },
          ],
          inUse: null,
          result: null,
          preview: null,
        };
      }
      case "formula_in_use": {
        const { fields, hidden } = plan;
        return {
          status: "checked",
          errors: [],
          inUse: { fields, hidden },
          result: null,
          preview: null,
        };
      }
      case "ok":
        return {
          status: "checked",
          errors: [],
          inUse: null,
          result: plan.result,
          preview:
            entryId === null
              ? null
              : await previewAt(client, tableId, entryId, plan),
        };
    }
  });
}

async function hasEntry(client: PoolClient, tableId: string, entryId: string) {
  if (!UUID.test(entryId)) return false;
  const { rows } = await client.query(
    "SELECT 1 FROM base_entry WHERE table_id = $1 AND id = $2",
    [tableId, entryId],
  );
  return rows.length > 0;
}

/** Calculated while reading, whether the field would keep it or not. */
async function previewAt(
  client: PoolClient,
  tableId: string,
  givenId: string,
  {
    field,
    visible,
    result,
  }: {
    field: PlannedField;
    visible: PlannedField[];
    result: FormulaType | null;
  },
): Promise<FormulaPreview> {
  if (!result) return { status: "unavailable" };
  const { id } = field;
  const entryId = givenId.toLowerCase();
  const tried = { ...field, formula: { ...field.formula!, result } };
  const fields = visible.filter((one) => one.id !== id).concat(tried);
  const found = (
    await calculateForEntries(client, tableId, [id], [entryId], {
      now: new Date(),
      reachable: new Map([[tableId.toLowerCase(), Promise.resolve(fields)]]),
    })
  ).get(entryId);
  if (!found) return { status: "error", ...TOO_LONG };
  const problem = found.errors?.[id];
  if (problem) return { status: "error", ...problem };
  if (found.unavailable) return { status: "unavailable" };
  const value = found.values[id];
  return value === undefined ? { status: "empty" } : { status: "value", value };
}

export type BaseFormulaUsePage = {
  items: DependentField[];
  /** How many more there are in all that the actor may not see. */
  hidden: number;
  /** Where the next page starts; null on the last page. */
  next: { id: string } | null;
};

/**
 * The formulas that name a field, by their id. Null when the field does not exist for the actor. Those
 * whose text the actor may not see are only counted.
 */
export function listFormulasUsing(
  actor: Actor,
  baseId: string,
  tableId: string,
  fieldId: string,
  { limit, after }: { limit: number; after: { id: string } | null },
): Promise<BaseFormulaUsePage | null> {
  return withActingAccount(actor, async (client) => {
    const field = (await seesTable(client, baseId, tableId))
      ? await selectBaseField(client, tableId, fieldId)
      : null;
    if (!field) return null;
    // One extra row tells whether another page follows.
    const { rows } = await client.query<DependentField>(
      `SELECT ${DEPENDENT_COLUMNS} FROM ${DEPENDENT_TABLES}
         JOIN base_formula_use u ON u.field_id = f.id
        WHERE u.used_field_id = $1 AND ($2::uuid IS NULL OR f.id > $2::uuid)
        ORDER BY f.id LIMIT $3`,
      [field.id, after?.id ?? null, limit + 1],
    );
    const counted = await client.query<{ hidden: number }>(
      "SELECT app.count_hidden_base_formulas($1) AS hidden",
      [field.id],
    );
    const items = rows.slice(0, limit);
    return {
      items,
      hidden: counted.rows[0]!.hidden,
      next: rows.length > limit ? { id: items.at(-1)!.id } : null,
    };
  });
}
