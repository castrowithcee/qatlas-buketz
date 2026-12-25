import type { Actor } from "@/lib/auth/actor";
import { withActingAccount } from "@/lib/db";
import type { BaseFieldType } from "@/lib/fields/value";
import { clientHasPlacePermission } from "@/lib/permissions";
import { DIAGRAM_KINDS, DIAGRAM_MAX, type DiagramKind } from "./rules";
import { changingBase, lockWritableBase, UUID, type Refused } from "./shared";

/**
 * The relations between the tables of a base, and where their cards stand. Reading needs project.view in
 * the base, arranging project.manage. What the account does not see is one anonymous end, "hidden".
 */

export type DiagramTable = {
  id: string;
  baseId: string;
  /** Null for a table of this base. */
  baseName: string | null;
  name: string;
  fields: { id: string; name: string; type: BaseFieldType }[];
};

export type DiagramRelation = {
  /** The table and the link field that it starts at. */
  tableId: string;
  fieldId: string;
  /** A table id or a kind. */
  to: string;
  /** The field of the other side, null without one that the account sees. */
  toFieldId: string | null;
  /** Whether an entry of the start takes several targets. */
  many: boolean;
  /** Whether several entries of the start may name the same target. */
  shared: boolean;
};

/** A card is named by the id of its table or by its kind. */
export type DiagramPosition = { node: string; x: number; y: number };

export type BaseDiagram = {
  tables: DiagramTable[];
  relations: DiagramRelation[];
  positions: DiagramPosition[];
  canArrange: boolean;
};

type Link = {
  fieldId: string;
  tableId: string;
  kind: "entry" | Exclude<DiagramKind, "hidden">;
  targetTableId: string | null;
  targetFieldId: string | null;
};
type FieldRow = {
  id: string;
  tableId: string;
  name: string;
  type: BaseFieldType;
  multiple: boolean;
  lacks: boolean;
};

/** Null when the base does not exist for the actor. Takes as many queries for many tables as for one. */
export function getBaseDiagram(
  actor: Actor,
  baseId: string,
): Promise<BaseDiagram | null> {
  if (!UUID.test(baseId)) return Promise.resolve(null);
  return withActingAccount(actor, async (client) => {
    const may = (permission: "project.view" | "project.manage") =>
      clientHasPlacePermission(client, "base", baseId, permission);
    if (!(await may("project.view"))) return null;
    // Row level security shows a link only to whoever sees both of its bases.
    const links = (
      await client.query<Link>(
        `SELECT field_id AS "fieldId", table_id AS "tableId", target_kind AS kind,
                target_table_id AS "targetTableId", target_field_id AS "targetFieldId"
           FROM base_link WHERE base_id = $1 OR target_base_id = $1`,
        [baseId],
      )
    ).rows;
    const tables = (
      await client.query<Omit<DiagramTable, "fields">>(
        `SELECT t.id, t.base_id AS "baseId", CASE WHEN t.base_id <> $1 THEN b.name END AS "baseName", t.name
           FROM base_table t JOIN base b ON b.id = t.base_id
          WHERE t.base_id = $1 OR t.id = ANY ($2::uuid[])
          ORDER BY t.base_id <> $1, lower(b.name), t.base_id, t.position, t.id`,
        [
          baseId,
          links.flatMap((link) =>
            link.targetTableId
              ? [link.tableId, link.targetTableId]
              : [link.tableId],
          ),
        ],
      )
    ).rows;
    const fields = (
      await client.query<FieldRow>(
        `SELECT id, table_id AS "tableId", name, type, multiple, lacks FROM base_field
          WHERE table_id = ANY ($1::uuid[]) ORDER BY table_id, position, id`,
        [tables.map(({ id }) => id)],
      )
    ).rows;
    const positions = (
      await client.query<DiagramPosition>(
        `SELECT COALESCE(table_id::text, kind) AS node, x, y FROM base_diagram_position
          WHERE base_id = $1 ORDER BY node`,
        [baseId],
      )
    ).rows;
    const { rows } = await client.query<{ open: boolean }>(
      "SELECT archived_at IS NULL AND app.base_refusal(id) IS NULL AS open FROM base WHERE id = $1",
      [baseId],
    );

    const byId = new Map(fields.map((field) => [field.id, field]));
    const relations: DiagramRelation[] = links.flatMap((link) => {
      const field = byId.get(link.fieldId);
      const to = link.kind === "entry" ? link.targetTableId : link.kind;
      if (!field || field.lacks || !to) return [];
      const other = link.targetFieldId ? byId.get(link.targetFieldId) : null;
      return [
        {
          tableId: link.tableId,
          fieldId: field.id,
          to,
          toFieldId: other?.id ?? null,
          many: field.multiple,
          shared: other?.multiple ?? true,
        },
      ];
    });
    // A link field of this base that no visible link names leads to what the account does not see.
    const named = new Set(
      links.flatMap((link) => [link.fieldId, link.targetFieldId]),
    );
    const own = new Set(
      tables.filter((table) => table.baseName === null).map(({ id }) => id),
    );
    for (const field of fields) {
      if (field.type !== "link" || field.lacks) continue;
      if (!own.has(field.tableId) || named.has(field.id)) continue;
      relations.push({
        tableId: field.tableId,
        fieldId: field.id,
        to: "hidden",
        toFieldId: null,
        many: field.multiple,
        shared: true,
      });
    }
    // In the order of the cards and their fields.
    const order = new Map(fields.map((field, index) => [field.id, index]));
    const cards = new Map(tables.map((table, index) => [table.id, index]));
    relations.sort(
      (a, b) =>
        cards.get(a.tableId)! - cards.get(b.tableId)! ||
        order.get(a.fieldId)! - order.get(b.fieldId)!,
    );
    return {
      tables: tables.map((table) => ({
        ...table,
        fields: fields
          .filter((field) => field.tableId === table.id)
          .map(({ id, name, type }) => ({ id, name, type })),
      })),
      relations,
      positions,
      canArrange: rows[0]!.open && (await may("project.manage")),
    };
  });
}

export type ArrangeBaseDiagramResult =
  | { status: "arranged" }
  | Refused
  /** A node that is neither a kind nor a table that the account sees, or a place off the sheet. */
  | { status: "invalid_position" };

/**
 * Puts cards where `moved` says. `placed` are cards without a stored position, at the place that they
 * are shown at: they keep it, so that they do not jump when the moved one is read again.
 */
export async function arrangeBaseDiagram(
  actor: Actor,
  baseId: string,
  {
    moved,
    placed = [],
  }: { moved: DiagramPosition[]; placed?: DiagramPosition[] },
): Promise<ArrangeBaseDiagramResult> {
  if (!UUID.test(baseId)) return { status: "not_found" };
  const all = [...moved, ...placed];
  const kinds: readonly string[] = DIAGRAM_KINDS;
  const valid = ({ node, x, y }: DiagramPosition) =>
    (kinds.includes(node) || UUID.test(node)) &&
    [x, y].every((n) => Number.isInteger(n) && n >= 0 && n <= DIAGRAM_MAX);
  if (!all.every(valid)) return { status: "invalid_position" };
  return changingBase<ArrangeBaseDiagramResult>(actor, async (client) => {
    const locked = await lockWritableBase(client, baseId);
    if (locked.status !== "ok") return locked;
    const tables = [...new Set(all.map(({ node }) => node))].filter((node) =>
      UUID.test(node),
    );
    const { rowCount } = await client.query(
      "SELECT 1 FROM base_table WHERE id = ANY ($1::uuid[])",
      [tables],
    );
    if (rowCount !== tables.length) return { status: "invalid_position" };
    const store = async (positions: DiagramPosition[], onConflict: string) => {
      // One statement may not touch a row twice.
      const last = [...new Map(positions.map((p) => [p.node, p])).values()];
      await client.query(
        `INSERT INTO base_diagram_position (workspace_id, base_id, table_id, kind, x, y)
         SELECT $1, $2, CASE WHEN n.node = ANY ($6) THEN NULL ELSE n.node END::uuid,
                CASE WHEN n.node = ANY ($6) THEN n.node END, n.x, n.y
           FROM unnest($3::text[], $4::int[], $5::int[]) AS n (node, x, y)
         ON CONFLICT (base_id, table_id, kind) ${onConflict}`,
        [
          locked.workspaceId,
          baseId,
          last.map(({ node }) => node),
          last.map(({ x }) => x),
          last.map(({ y }) => y),
          kinds,
        ],
      );
    };
    await store(moved, "DO UPDATE SET x = excluded.x, y = excluded.y");
    await store(placed, "DO NOTHING");
    return { status: "arranged" };
  });
}
