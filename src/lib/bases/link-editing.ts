import type { Actor } from "@/lib/auth/actor";
import { withActingAccount } from "@/lib/db";
import type { BaseFieldType } from "@/lib/fields/value";
import { clientHasPlacePermission } from "@/lib/permissions";
import { FITS, fitsResult } from "./formula-plan";
import { getBaseField, listBaseFields, listLackingBaseFields } from "./fields";
import { LOOKUP_AGGREGATIONS, type LookupAggregation } from "./rules";
import { UUID } from "./shared";
import { getBaseTable } from "./tables";

/**
 * What the windows of links and lookups offer. Only for who may manage the fields of an open base:
 * null otherwise, the same as for a base that does not exist.
 */

export type LinkTargetTable = {
  id: string;
  name: string;
  baseId: string;
  /** Null for a table of the base that asked. */
  baseName: string | null;
  /** Whether the other side of a link can be a field of this table, or why not. */
  otherSide: "ok" | "forbidden" | "archived" | "protected";
};

/**
 * The tables that a new link field of the base can lead to: all of the workspace that the account
 * sees, those of the base first. Tasks, projects and pages can always be chosen.
 */
export function listBaseLinkTargets(
  actor: Actor,
  baseId: string,
): Promise<LinkTargetTable[] | null> {
  if (!UUID.test(baseId)) return Promise.resolve(null);
  return withActingAccount(actor, async (client) => {
    if (
      !(await clientHasPlacePermission(
        client,
        "base",
        baseId,
        "project.manage",
      ))
    ) {
      return null;
    }
    const { rows } = await client.query<LinkTargetTable & { open: boolean }>(
      `SELECT t.id, t.name, t.base_id AS "baseId", CASE WHEN t.base_id <> $1 THEN b.name END AS "baseName",
              CASE WHEN b.id NOT IN (SELECT app.places_with_permission('project.manage')) THEN 'forbidden'
                   WHEN b.archived_at IS NOT NULL THEN 'archived'
                   WHEN app.base_refusal(b.id) IS NOT NULL THEN 'protected' ELSE 'ok' END AS "otherSide",
              (SELECT archived_at IS NULL AND app.base_refusal(id) IS NULL FROM base WHERE id = $1) AS open
         FROM base_table t JOIN base b ON b.id = t.base_id
        WHERE b.workspace_id = (SELECT workspace_id FROM base WHERE id = $1)
        ORDER BY t.base_id <> $1, lower(b.name), b.id, t.position, t.id`,
      [baseId],
    );
    if (rows[0] && !rows[0].open) return null;
    return rows.map(({ id, name, baseId, baseName, otherSide }) => ({
      id,
      name,
      baseId,
      baseName,
      otherSide,
    }));
  });
}

export type LookupLink = {
  /** A link field of the table. */
  fieldId: string;
  name: string;
  /** What can be read of the linked entries, each with what can be made of it. */
  fields: {
    id: string;
    name: string;
    type: BaseFieldType;
    aggregations: Exclude<LookupAggregation, "count">[];
  }[];
};

const READS = LOOKUP_AGGREGATIONS.filter((one) => one !== "count");

/** The link fields that a new lookup of the table can read through. A count needs none of their fields. */
export async function listBaseLookupChoices(
  actor: Actor,
  baseId: string,
  tableId: string,
): Promise<LookupLink[] | null> {
  if (!(await listBaseLinkTargets(actor, baseId))) return null;
  const all = { limit: 500, after: null };
  const own = await listBaseFields(actor, baseId, tableId, all);
  if (!own) return null;
  const lacking = await listLackingBaseFields(actor, baseId, tableId);
  const links: LookupLink[] = [];
  for (const { id, name, link } of own.items) {
    if (!link || lacking.has(id)) continue;
    const { target } = link;
    const page =
      target &&
      (await listBaseFields(actor, target.baseId, target.tableId, all));
    const fields = (page?.items ?? []).flatMap((field) => {
      const { formula } = field;
      // As the check of a new lookup: a formula has to keep its values.
      const aggregations =
        field.type !== "formula"
          ? READS.filter((one) => FITS[one](field.type))
          : formula?.stored
            ? READS.filter((one) => fitsResult(one, formula.result))
            : [];
      return aggregations.length
        ? [{ id: field.id, name: field.name, type: field.type, aggregations }]
        : [];
    });
    links.push({ fieldId: id, name, fields });
  }
  return links;
}

export type LinkFieldEditing = {
  name: string;
  description: string;
  version: number;
  multiple: boolean;
  kind: "entry" | "task" | "project" | "page";
  /** Of the table of the field. */
  tableName: string;
  /** Null when the account does not see it, or for what is no table. */
  target: LinkTargetTable | null;
  /** The field of the other side, null without one that the account sees. */
  other: { name: string; version: number; multiple: boolean } | null;
};

/** One link field as its window shows it. */
export async function getBaseLinkEditing(
  actor: Actor,
  baseId: string,
  tableId: string,
  fieldId: string,
): Promise<LinkFieldEditing | null> {
  const targets = await listBaseLinkTargets(actor, baseId);
  if (!targets) return null;
  const table = await getBaseTable(actor, baseId, tableId);
  const field = await getBaseField(actor, baseId, tableId, fieldId);
  if (!table || !field?.link) return null;
  const { kind, multiple, target } = field.link;
  const other = target?.fieldId
    ? await getBaseField(actor, target.baseId, target.tableId, target.fieldId)
    : null;
  return {
    name: field.name,
    description: field.description,
    version: field.version,
    multiple,
    kind,
    tableName: table.name,
    target: targets.find(({ id }) => id === target?.tableId) ?? null,
    other: other && {
      name: other.name,
      version: other.version,
      multiple: other.link!.multiple,
    },
  };
}
