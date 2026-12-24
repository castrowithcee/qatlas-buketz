import type { Metadata } from "next";
import { notFound } from "next/navigation";
import {
  getBase,
  getBaseField,
  getBaseTable,
  listBaseFieldOptions,
  listBaseFields,
  listBaseMembers,
  type BaseField,
} from "@/lib/bases";
import type { Actor } from "@/lib/auth/actor";
import { hasOptions } from "@/lib/fields/value";
import { requireBaseTables } from "../../../base";
import { TableBar } from "../../../table-bar";
import { FieldList } from "./field-list";
import { linkText, lookupText } from "./field-text";

export const metadata: Metadata = { title: "Felder – Buketz" };

/** What a link or a lookup leads to, in words. What the actor does not see gets no name. */
async function describe(
  actor: Actor,
  baseId: string,
  field: BaseField,
  fields: BaseField[],
): Promise<string | null> {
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

export default async function BaseFieldsPage({
  params,
}: {
  params: Promise<{ id: string; baseId: string; tableId: string }>;
}) {
  const { id, baseId, tableId } = await params;
  const { actor, base, tables, canManage } = await requireBaseTables(
    id,
    baseId,
  );
  if (!tables.some((table) => table.id === tableId)) notFound();
  const page = await listBaseFields(actor, baseId, tableId, {
    limit: 500,
    after: null,
  });
  if (!page) notFound();
  const manages = canManage && !base.archived;
  // Only whom the base already shows can be chosen as a default here.
  const members = manages ? await listBaseMembers(actor, baseId) : null;
  const fields = await Promise.all(
    page.items.map(async (field) => ({
      id: field.id,
      name: field.name,
      description: field.description,
      type: field.type,
      format: field.format,
      required: field.required,
      defaultValue: field.defaultValue,
      version: field.version,
      detail: await describe(actor, baseId, field, page.items),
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
  return (
    <>
      <h2 className="sr-only">
        Felder von {tables.find((table) => table.id === tableId)!.name}
      </h2>
      <TableBar
        key={tableId}
        workspaceId={id}
        baseId={baseId}
        tables={tables.map(({ id, name, description, version }) => ({
          id,
          name,
          description,
          version,
        }))}
        current={tableId}
        view="fields"
        canManage={manages}
      />
      <FieldList
        key={`fields-${tableId}`}
        workspaceId={id}
        baseId={baseId}
        tableId={tableId}
        fields={fields}
        people={
          members?.status === "ok"
            ? members.members.map(({ userId, name }) => ({ id: userId, name }))
            : []
        }
        canManage={manages}
      />
    </>
  );
}
