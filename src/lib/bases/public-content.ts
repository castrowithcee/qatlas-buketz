import type { Actor } from "@/lib/auth/actor";
import type { Color } from "@/lib/catalogs/rules";
import { withActingAccount } from "@/lib/db";
import { withFormat } from "@/lib/formulas/types";
import type { BaseEntry, BaseEntryValues } from "./entry";
import { filterConditions } from "./entry-filter";
import { listBaseEntries } from "./entry-query";
import { listBaseFields, type BaseField } from "./fields";
import { periodOf } from "./periods";
import { MAX_PUBLIC_CELLS, MAX_PUBLIC_CHARACTERS } from "./public-budget";
import type { PublicBaseCell, PublicBaseContent } from "./public-format";
import {
  stillPublic,
  type FormulaUses,
  type PublicBaseDefinition,
} from "./public-rules";
import { MAX_SORT_FIELDS, type BaseInterval } from "./rules";
import { dayText, numberText, periodText } from "./value-text";

/** Makes what everybody reads of a base on a public page. */

export const MAX_PUBLIC_ENTRIES = 500;
const MAX_TEXT = 2_000;

type Option = {
  id: string;
  fieldId: string;
  name: string;
  color: Color;
  icon: string | null;
};

/** The fields of a table and what its formulas read. Null when the account does not see it. */
export async function loadPublicSource(
  actor: Actor,
  baseId: string,
  tableId: string,
): Promise<{ fields: BaseField[]; uses: FormulaUses } | null> {
  const page = await listBaseFields(actor, baseId, tableId, {
    limit: 1_000,
    after: null,
  });
  if (!page) return null;
  const { rows } = await withActingAccount(actor, (client) =>
    client.query<{ id: string; uses: string[] }>(
      `SELECT u.field_id AS id, json_agg(u.used_field_id) AS uses
         FROM base_formula_use u JOIN base_field f ON f.id = u.field_id
        WHERE f.table_id = $1 GROUP BY u.field_id`,
      [tableId],
    ),
  );
  return {
    fields: page.items,
    uses: new Map(rows.map(({ id, uses }) => [id, uses])),
  };
}

const loadOptions = (actor: Actor, fieldIds: string[]): Promise<Option[]> =>
  withActingAccount(actor, async (client) => {
    const { rows } = await client.query<Option>(
      `SELECT id, field_id AS "fieldId", name, color, icon FROM base_field_option
        WHERE field_id = ANY ($1::uuid[]) ORDER BY position, id`,
      [fieldIds],
    );
    return rows;
  });

const shorten = (text: string) =>
  text.length > MAX_TEXT ? `${text.slice(0, MAX_TEXT).toWellFormed()}…` : text;

function textOf(field: BaseField, value: unknown): string {
  if (typeof value === "boolean") return value ? "Ja" : "Nein";
  const result = withFormat(field.formula?.result ?? null, field.format);
  if (typeof value === "number") {
    return numberText(
      value,
      result?.kind === "number" ? result.format : field.format,
    );
  }
  return field.type === "date" || result?.kind === "date"
    ? dayText(String(value))
    : String(value);
}

function cellOf(
  field: BaseField,
  value: BaseEntryValues[string] | undefined,
  options: Map<string, Option>,
): PublicBaseCell {
  if (value === undefined || value === null || value === "") return null;
  if (field.type === "single_select" || field.type === "multi_select") {
    const chosen = [value].flat().flatMap((id) => {
      const option = options.get(String(id));
      return option?.fieldId === field.id
        ? {
            name: option.name,
            color: option.color,
            ...(option.icon && { icon: option.icon }),
          }
        : [];
    });
    return chosen.length > 0 ? { options: chosen } : null;
  }
  // None of the public types has several values.
  if (Array.isArray(value)) return null;
  const text = textOf(field, value);
  return field.type === "url"
    ? { text: shorten(text), href: text }
    : { text: shorten(text) };
}

const NO_VALUE = "Ohne Wert";

type Group = { name: string; href?: string };
/** The groups that an entry stands in. */
function groupsOf(
  { values }: BaseEntry,
  field: BaseField,
  interval: BaseInterval,
  options: Map<string, Option>,
): Group[] {
  const value = values[field.id];
  const cell = cellOf(field, value, options);
  if (!cell) return [{ name: NO_VALUE }];
  if ("options" in cell) return cell.options.map(({ name }) => ({ name }));
  const isDay = field.type === "date" || field.formula?.result?.kind === "date";
  return [
    {
      name: isDay
        ? periodText(periodOf(String(value).slice(0, 10), interval), interval)
        : cell.text,
      ...("href" in cell && { href: cell.href }),
    },
  ];
}

export type MadePublicContent = {
  /** Null when nothing may be shown now. */
  content: PublicBaseContent | null;
  /** When it has to be made again even if nothing changes, as "5 minutes". */
  again: string | null;
};
const nothing = (again: string | null = null): MadePublicContent => ({
  content: null,
  again,
});
/** For what depends on the time or on other tables, whose changes nobody tells. */
const REGULARLY = "5 minutes";
const SOON = "5 seconds";

/**
 * Reads what the definition shows, with the rights of the account. Everything has to come from one state of the
 * database: a field that is changed in between would be read as what it no longer is.
 */
export async function makePublicContent(
  actor: Actor,
  baseId: string,
  definition: PublicBaseDefinition,
): Promise<MadePublicContent> {
  const { tableId, presentation, filter } = definition;
  const source = await loadPublicSource(actor, baseId, tableId);
  const kept = source && stillPublic(definition, source.fields, source.uses);
  if (!kept || kept.fields.length === 0) return nothing();
  const { fields, group } = kept;
  const deciding = new Set(
    [...filterConditions(filter), ...definition.sort].map(
      ({ fieldId }) => fieldId,
    ),
  );
  const decided = source.fields.filter(({ id }) => deciding.has(id));
  // A value that is still to be converted counts as empty, which a filter would take for an answer.
  if (decided.some(({ conversion }) => conversion)) return nothing(SOON);
  const groupField = source.fields.find(({ id }) => id === group?.fieldId);
  const read = groupField ? [...fields, groupField] : fields;
  const page = await listBaseEntries(actor, baseId, tableId, {
    filter,
    sort: [
      ...(group
        ? [{ fieldId: group.fieldId, descending: group.descending ?? false }]
        : []),
      ...definition.sort.filter(({ fieldId }) => fieldId !== group?.fieldId),
    ].slice(0, MAX_SORT_FIELDS),
    fieldIds: read.map(({ id }) => id),
    limit: MAX_PUBLIC_ENTRIES,
    after: null,
  });
  if (page.status !== "ok") {
    return nothing(page.status === "too_slow" ? REGULARLY : null);
  }
  if (page.pendingEntries && decided.some(({ type }) => type === "formula")) {
    return nothing(SOON);
  }
  const options = new Map(
    (
      await loadOptions(
        actor,
        read.map(({ id }) => id),
      )
    ).map((option) => [option.id, option]),
  );

  const groups = new Map<string | null, PublicBaseContent["groups"][number]>();
  if (groupField) {
    // In the order of the options, which the entries do not follow when they have several.
    const own = [...options.values()].filter(
      ({ fieldId }) => fieldId === groupField.id,
    );
    if (group?.descending) own.reverse();
    for (const { name } of own) groups.set(name, { name, rows: [] });
  }
  let left = MAX_PUBLIC_CHARACTERS;
  let cells = MAX_PUBLIC_CELLS;
  let shown = 0;
  for (const entry of page.items) {
    const row = fields.map((field) =>
      cellOf(field, entry.values[field.id], options),
    );
    const own: (Group | { name: null })[] = groupField
      ? groupsOf(entry, groupField, group?.interval ?? "day", options)
      : [{ name: null }];
    left -= JSON.stringify(row).length * own.length;
    cells -= row.length * own.length;
    if (left < 0 || cells < 0) break;
    shown++;
    for (const one of new Map(own.map((it) => [it.name, it])).values()) {
      const known = groups.get(one.name);
      if (known) known.rows.push(row);
      else groups.set(one.name, { ...one, rows: [row] });
    }
  }
  const isTimed = source.fields.some(
    ({ id, type, formula }) =>
      (deciding.has(id) || read.some((field) => field.id === id)) &&
      (type === "formula"
        ? !formula?.kept
        : ["link", "lookup", "file"].includes(type)),
  );
  return {
    content: {
      presentation,
      columns: fields.map(({ name }) => name),
      groups: [...groups.values()].filter(({ rows }) => rows.length > 0),
      more: page.next !== null || shown < page.items.length,
    },
    again: isTimed ? REGULARLY : null,
  };
}
