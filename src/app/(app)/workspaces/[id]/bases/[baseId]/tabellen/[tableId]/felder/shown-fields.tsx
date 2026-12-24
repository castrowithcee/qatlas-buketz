import { BASE_FIELD_TYPE_LABELS } from "@/app/_ui/field-type-labels";
import { FormulaText } from "@/app/_ui/formula/formula-text";
import type { Actor } from "@/lib/auth/actor";
import {
  getBase,
  getBaseField,
  getBaseTable,
  listBaseFieldOptions,
  listBaseFields,
  listBaseMembers,
  listLackingBaseFields,
  type BaseField,
} from "@/lib/bases";
import { FIRST_FIELD_TYPES } from "@/lib/bases/fields";
import { BASE_CONVERSIONS } from "@/lib/fields/conversion-rules";
import { getFormulaFields } from "@/lib/bases/formula-editing";
import { hasOptions } from "@/lib/fields/value";
import { FormulaSchema } from "@/lib/formulas";
import { loadRules } from "../../../regeln/rule-data";
import { linkText, lookupText } from "./field-text";
import type { People, ShownField } from "./types";

/** What a link or a lookup leads to, in words. What the actor does not see gets no name. */
async function describe(
  actor: Actor,
  baseId: string,
  field: BaseField,
  fields: BaseField[],
): Promise<string | null> {
  if (field.formula?.text === null) {
    return `${BASE_FIELD_TYPE_LABELS.formula}: Keine Berechtigung`;
  }
  if (field.link) {
    const { target } = field.link;
    const table =
      target && (await getBaseTable(actor, target.baseId, target.tableId));
    const other =
      target && target.baseId !== baseId
        ? await getBase(actor, target.baseId)
        : null;
    return linkText(field.link, table?.name ?? null, other?.name);
  }
  if (field.lookup) {
    const { linkFieldId, target, aggregation } = field.lookup;
    const read =
      target &&
      (await getBaseField(
        actor,
        target.baseId,
        target.tableId,
        target.fieldId,
      ));
    const through = fields.find(({ id }) => id === linkFieldId);
    return lookupText(aggregation, read?.name ?? null, through?.name ?? null);
  }
  return null;
}

/** By button of the table the rule it sets off, in words. */
async function loadButtonRules(actor: Actor, baseId: string, tableId: string) {
  const base = await getBase(actor, baseId);
  const data =
    base &&
    (await loadRules(actor, base.workspaceId, baseId, [
      { id: tableId, name: "" },
    ]));
  if (!data || typeof data === "string") return null;
  return new Map(
    data.rules.flatMap(({ trigger, when, then, active }) =>
      trigger.type === "entry.button_pressed" && trigger.tableId === tableId
        ? [
            [
              trigger.fieldId,
              { sentence: `Wenn ${when}, dann ${then}`, active },
            ],
          ]
        : [],
    ),
  );
}

/** The fields of a table as their forms take them. Null when the actor does not see the table. */
export async function loadShownFields(
  actor: Actor,
  baseId: string,
  tableId: string,
  /** The options and whom a default can name are only for who may change them. */
  manages: boolean,
): Promise<{ fields: ShownField[]; people: People } | null> {
  const page = await listBaseFields(actor, baseId, tableId, {
    limit: 500,
    after: null,
  });
  if (!page) return null;
  // Only whom the base already shows can be chosen as a default here.
  const members = manages ? await listBaseMembers(actor, baseId) : null;
  const lacking = await listLackingBaseFields(actor, baseId, tableId);
  const reached = page.items.some(({ formula }) => formula?.text)
    ? await getFormulaFields(actor, baseId, tableId)
    : null;
  const rules =
    manages && page.items.some(({ type }) => type === "button")
      ? await loadButtonRules(actor, baseId, tableId)
      : null;
  const schema = new FormulaSchema(
    reached?.status === "ok" ? reached.fields : [],
  );
  const fields = await Promise.all(
    page.items.map(async (field, index) => ({
      id: field.id,
      name: field.name,
      description: field.description,
      type: field.type,
      format: field.format,
      required: field.required,
      defaultValue: field.defaultValue,
      version: field.version,
      label: field.label,
      rule: rules?.get(field.id) ?? null,
      conversion: field.conversion,
      // The first field names the entries.
      targets: BASE_CONVERSIONS[field.type].filter(
        (to) => index > 0 || FIRST_FIELD_TYPES.includes(to),
      ),
      formula: manages ? (field.formula?.stored ?? null) : null,
      written: field.formula?.text ? (
        <FormulaText text={field.formula.text} place={{ schema, tableId }} />
      ) : undefined,
      detail: lacking.has(field.id)
        ? `${BASE_FIELD_TYPE_LABELS[field.type]}: Nicht verfügbar`
        : await describe(actor, baseId, field, page.items),
      options:
        manages && hasOptions(field.type)
          ? ((
              await listBaseFieldOptions(actor, baseId, tableId, field.id, {
                limit: 500,
                after: null,
              })
            )?.items ?? [])
          : [],
    })),
  );
  return {
    fields,
    people:
      members?.status === "ok"
        ? members.members.map(({ userId, name }) => ({ id: userId, name }))
        : [],
  };
}
