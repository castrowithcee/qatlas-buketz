import type { PoolClient } from "pg";
import {
  checkFormula,
  formulaPieces,
  isNumeric,
  loadFormula,
  showFormula,
  type FormulaError,
  type FormulaErrorCode,
  type FormulaType,
} from "@/lib/formulas";
import { UUID } from "./entry";
import type { BaseField, NumberFormat } from "./fields";
import {
  errorAt,
  resettleFormulas,
  schemaOf,
  settleFormulas,
  unstoredUse,
  withoutConcealed,
  type FormulaPlan,
  type PlannedField,
} from "./formula-plan";

/**
 * Formulas in the database, for the operations on fields and within their transactions. What a
 * formula is written against and shown with are the fields that the actor sees. Its type and whether
 * its values are kept come from all fields, whoever sees them.
 */

/** A field that formulas or lookups of others depend on, as far as the actor sees that. */
export type DependentField = {
  id: string;
  name: string;
  tableId: string;
  tableName: string;
  baseId: string;
  baseName: string;
};
export type FormulaInUse = {
  status: "formula_in_use";
  /** Formulas and lookups that would no longer work. */
  fields: DependentField[];
  /** How many more there are that the actor may not see. */
  hidden: number;
};
export type InvalidFormula = {
  status: "invalid_formula";
  /** Places are in the text that was given. */
  errors: FormulaError[];
};

/** A format is only for numbers, as far as the actor may know that these are some. */
export type UnfitFormat = { status: "unfit_format" };

/** A plan that takes no account of formulas and lookups in personal areas of others. */
export type OpenPlan = FormulaPlan & {
  /** The ids of those that depend on the field, for resettle once the plan is written. */
  concealed: string[];
};

/** With the names of the fields, or as it is stored, with their ids. */
export type FormulaText = string | { stored: string };

/**
 * Has changes of formulas and of what they read in a workspace wait for each other, because they
 * judge fields of several bases. Call it before a base is locked.
 */
export async function lockFormulas(client: PoolClient, baseId: string) {
  if (!UUID.test(baseId)) return;
  await client.query(
    `SELECT pg_advisory_xact_lock(hashtextextended('base_formula ' || b.workspace_id, 0))
       FROM base b WHERE b.id = $1`,
    [baseId],
  );
}

/** The fields that formulas of the table can name, as the actor sees them. */
export async function loadVisible(client: PoolClient, tableId: string) {
  const { rows } = await client.query<{ field: PlannedField }>(
    `SELECT f.field
       FROM app.base_formula_fields(ARRAY(SELECT app.base_linked_tables(ARRAY[$1::uuid]))) f (field)`,
    [tableId],
  );
  return rows.map(({ field }) => field);
}

/**
 * What a formula written for the table means there, without saving it: of the field with that id, or
 * of a new one, and with the format the field gets. The caller has checked that the actor manages the
 * base.
 */
export async function planFormula(
  client: PoolClient,
  given: { baseId: string; tableId: string; formula: FormulaText },
  { id: fieldId, format }: { id: string | null; format: NumberFormat | null },
): Promise<
  | InvalidFormula
  | FormulaInUse
  | UnfitFormat
  | ({ status: "ok" } & OpenPlan & {
        result: FormulaType | null;
        /** As it would be, and all fields that the actor sees, with those that it reads. */
        field: PlannedField;
        visible: PlannedField[];
      })
> {
  const { formula } = given;
  const baseId = given.baseId.toLowerCase();
  const tableId = given.tableId.toLowerCase();
  const visible = await loadVisible(client, tableId);
  const seen = { schema: schemaOf(visible), tableId };
  const text = typeof formula === "string" ? formula : formula.stored;
  const checked =
    typeof formula === "string"
      ? checkFormula(text, seen)
      : loadFormula(text, seen);
  if (!checked.ok) return { status: "invalid_formula", errors: checked.errors };
  const refuse = (
    at: string | null,
    code: FormulaErrorCode,
    message: string,
  ): InvalidFormula => ({
    status: "invalid_formula",
    errors: [errorAt(text, seen, at, code, message)],
  });
  // An id of something hidden gets the same answer whether it exists or not.
  for (const piece of formulaPieces(text, seen)) {
    if (piece.kind !== "field") continue;
    const hidden = piece.path.find(({ state }) => state === "hidden");
    if (hidden) return refuse(hidden.fieldId, "unknown_field", NO_ACCESS);
  }
  if (format && !isNumeric(checked.formula.type)) {
    return { status: "unfit_format" };
  }
  const names = new Map(visible.map((field) => [field.id, field]));
  const unstored = unstoredUse(checked.formula.uses, names);
  if (unstored) {
    return refuse(
      unstored.id,
      "unstored_formula",
      `„${unstored.name}“ wird erst beim Lesen berechnet und lässt sich nicht über eine Verknüpfung lesen`,
    );
  }

  // As it is for a field that does not exist yet.
  const id = fieldId ?? NEW_FIELD;
  const { fields, concealed } = withoutConcealed(
    await loadAll(client, tableId, fieldId),
    id,
  );
  const field: PlannedField = {
    ...(fields.find((field) => field.id === fieldId) ?? {
      name: "",
      link: null,
      lookup: null,
      version: 0,
    }),
    baseId,
    tableId,
    id,
    type: "formula",
    format,
    formula: {
      source: checked.formula.stored,
      result: null,
      stored: false,
      bases: [],
      uses: checked.formula.uses.map(({ fieldId }) => fieldId),
    },
  };
  const settled = settleFormulas(fields, { ...field });
  switch (settled.status) {
    case "ok":
      return {
        ...settled,
        concealed,
        result: checked.formula.type,
        field,
        visible,
      };
    case "unfit_format":
      return settled;
    case "in_use":
      return describeInUse(client, settled.fieldIds);
    // Everything that the actor sees fits.
    case "unfit":
      return refuse(
        null,
        "type_mismatch",
        "Diese Formel passt nicht zu Feldern, auf die du keinen Zugriff hast",
      );
    default: {
      const { status, fieldIds } = settled;
      const isCycle = status === "cycle";
      const [first, second = first] = fieldIds;
      const path = (isCycle ? [...fieldIds, first!] : fieldIds).flatMap(
        (one) => {
          const field = names.get(one);
          return field?.tableId === tableId ? [`„${field.name}“`] : [];
        },
      );
      return refuse(
        first === id ? second! : null,
        isCycle ? "circular_field" : "chain_too_long",
        isCycle
          ? `Diese Felder brauchen einander im Kreis: ${path.join(", ")}`
          : `Zu viele Felder bauen aufeinander auf: ${shorten(path).join(", ")}`,
      );
    }
  }
}
const NEW_FIELD = "";
const NO_ACCESS =
  "Auf die Felder hinter dieser Verknüpfung hast du keinen Zugriff";

const shorten = (names: string[]) =>
  names.length > 6 ? [...names.slice(0, 3), "…", ...names.slice(-2)] : names;

async function loadAll(
  client: PoolClient,
  tableId: string,
  changedId: string | null,
) {
  const { rows } = await client.query<{ field: PlannedField }>(
    "SELECT f.field FROM app.all_base_formula_fields($1, $2) f (field)",
    [tableId, changedId],
  );
  return rows.map(({ field }) => field);
}

/** What becomes of the formulas that depend on a field when it changes like this and keeps its own. */
export async function planDependents(
  client: PoolClient,
  field: Pick<BaseField, "id" | "tableId">,
  change: { format: NumberFormat | null; multiple: boolean | null },
): Promise<FormulaInUse | UnfitFormat | ({ status: "ok" } & OpenPlan)> {
  const { fields, concealed } = withoutConcealed(
    await loadAll(client, field.tableId, field.id),
    field.id,
  );
  const before = fields.find(({ id }) => id === field.id)!;
  const settled = settleFormulas(fields, {
    ...before,
    format: change.format,
    // Its target only from here, because the actor may not see it.
    link: before.link && { ...before.link, multiple: !!change.multiple },
  });
  if (settled.status === "ok") return { ...settled, concealed };
  if (settled.status === "unfit_format") return settled;
  if (settled.status === "in_use") {
    return describeInUse(client, settled.fieldIds);
  }
  throw new Error(`The formulas of a table are ${settled.status}`);
}

/** Names those that the actor may know to depend on something, and counts the others. */
export async function describeInUse(
  client: PoolClient,
  fieldIds: string[],
): Promise<FormulaInUse> {
  const { rows } = await client.query<DependentField>(
    `SELECT ${DEPENDENT_COLUMNS} FROM ${DEPENDENT_TABLES}
      WHERE f.id = ANY ($1::uuid[])
        AND (EXISTS (SELECT 1 FROM base_formula m WHERE m.field_id = f.id)
          OR EXISTS (SELECT 1 FROM base_lookup k WHERE k.field_id = f.id))
      ORDER BY lower(b.name), lower(t.name), f.position, f.id`,
    [fieldIds],
  );
  return {
    status: "formula_in_use",
    fields: rows,
    hidden: fieldIds.length - rows.length,
  };
}
/** Of a DependentField. */
export const DEPENDENT_COLUMNS = `f.id, f.name, f.table_id AS "tableId", t.name AS "tableName",
            f.base_id AS "baseId", b.name AS "baseName"`;
export const DEPENDENT_TABLES =
  "base_field f JOIN base_table t ON t.id = f.table_id JOIN base b ON b.id = f.base_id";

/** Whether a kept formula reads the field. The caller manages the base and so sees all of these. */
export async function isInKeptFormula(
  client: PoolClient,
  fieldId: string,
): Promise<boolean> {
  const { rows } = await client.query<{ used: boolean }>(
    `SELECT EXISTS (SELECT 1 FROM base_formula_use u JOIN base_formula m ON m.field_id = u.field_id
                     WHERE u.used_field_id = $1 AND m.stored) AS used`,
    [fieldId],
  );
  return rows[0]!.used;
}

/** A field that has changed along with another one. */
export type Settled = {
  id: string;
  baseId: string;
  /** Null when nobody is to be told: a personal area is the cause, and the field is not in it. */
  version: number | null;
};
export const SETTLED = `settled_id AS id, place_id AS "baseId", now_version AS version`;

/**
 * Writes what the formulas with these ids result in now, and marks those formulas and lookups that no
 * longer fit what they read. Tells which fields have a new version by it, and which of those that do not
 * fit lie in a personal area of somebody else.
 */
export async function resettle(
  client: PoolClient,
  tableId: string,
  ids: string[],
): Promise<{ settled: Settled[]; unfit: string[]; concealed: Set<string> }> {
  const { rows } = await client.query<{ field: PlannedField }>(
    "SELECT f.field FROM app.settled_base_formula_fields($1, $2::uuid[]) f (field)",
    [tableId, ids],
  );
  const fields = rows.map(({ field }) => field);
  const { writes, unfit } = resettleFormulas(fields, new Set(ids));
  const settled =
    writes.length + unfit.length > 0
      ? await client.query<Settled>(
          `SELECT ${SETTLED} FROM app.resettle_base_formulas($1, $2::jsonb, $3::uuid[])`,
          [tableId, JSON.stringify(writes), unfit],
        )
      : { rows: [] };
  return {
    settled: settled.rows,
    unfit,
    concealed: new Set(
      fields.filter(({ concealed }) => concealed).map(({ id }) => id),
    ),
  };
}

/**
 * Writes the plan for the table and tells which fields have changed by it, those of other tables
 * included. newId is the one that a new field got meanwhile.
 */
export async function writeFormulas(
  client: PoolClient,
  tableId: string,
  { writes, outdates }: FormulaPlan,
  newId?: string,
): Promise<Settled[]> {
  const { rows } = await client.query<Settled>(
    `SELECT written_id AS id, place_id AS "baseId", now_version AS version
       FROM app.set_base_formulas($1, $2::jsonb)`,
    [
      tableId,
      JSON.stringify(
        writes.map((write) => ({ ...write, id: write.id || newId })),
      ),
    ],
  );
  // Afterwards, because it counts only where a formula is kept.
  if (outdates) await outdateFormulas(client, [tableId]);
  return rows;
}

/**
 * The one place that everything goes through after which the kept results of these tables no longer
 * count: a formula, its fields, the names of their options or the time zone of the base changed. Raises
 * their formula_revision, an entry with a lower one waits to be calculated again, and has the worker do
 * that. The caller holds the lock of the base. The names of accounts do the same in the database, see
 * app.outdate_account_name.
 */
export async function outdateFormulas(
  client: PoolClient,
  tableIds: string[],
): Promise<void> {
  await client.query("SELECT app.outdate_base_formulas($1::uuid[])", [
    tableIds,
  ]);
}

/**
 * Adds text and type to the formulas among these fields of one table. One whose text the actor may not
 * see does not tell its format either, which gives away the type.
 */
export async function showFormulas<
  T extends Pick<BaseField, "id" | "type" | "format" | "formula">,
>(client: PoolClient, tableId: string, fields: T[]): Promise<T[]> {
  const ids = fields.flatMap(({ id, type }) => (type === "formula" ? id : []));
  if (ids.length === 0) return fields;
  const { rows } = await client.query<{ field: PlannedField }>(
    `SELECT f.field
       FROM app.base_formula_fields(ARRAY(
              SELECT $1::uuid
              UNION
              SELECT n.table_id FROM base_formula_use u JOIN base_field n ON n.id = u.used_field_id
               WHERE u.field_id = ANY ($2::uuid[]))) f (field)`,
    [tableId, ids],
  );
  // What lacks something deleted is not calculated, but its text can still be read and changed.
  const lacking = await client.query<{ id: string; source: string }>(
    `SELECT m.field_id AS id, m.source FROM base_formula_with_trash m JOIN base_field f ON f.id = m.field_id
      WHERE m.field_id = ANY ($1::uuid[]) AND f.lacks`,
    [ids],
  );
  const sources = new Map(lacking.rows.map(({ id, source }) => [id, source]));
  const known = rows.map(({ field }) => field);
  const place = { schema: schemaOf(known), tableId: tableId.toLowerCase() };
  const formulas = new Map(known.map(({ id, formula }) => [id, formula]));
  return fields.map((field) => {
    if (field.type !== "formula") return field;
    const formula = formulas.get(field.id);
    const source = sources.get(field.id);
    if (source !== undefined) {
      const text = showFormula(source, place);
      return {
        ...field,
        formula: { text, stored: source, result: null, kept: false },
      };
    }
    if (!formula) return { ...field, format: null };
    const { result, stored } = formula;
    const text = showFormula(formula.source, place);
    return {
      ...field,
      formula: { text, stored: formula.source, result, kept: stored },
    };
  });
}
