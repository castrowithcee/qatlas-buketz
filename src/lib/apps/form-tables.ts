import type { Actor } from "@/lib/auth/actor";
import {
  listBaseFieldOptions,
  listBaseFields,
  listBaseTables,
  type BaseFieldCursor,
  type BaseFieldOptionCursor,
  type BaseTableCursor,
} from "@/lib/bases";
import { UUID } from "@/lib/bases/shared";
import { hasOptions } from "@/lib/fields/value";
import { all, formTraits, type AppEditorOptions } from "./editor-options";

type Table = AppEditorOptions["tables"][number];
/** A table as far as setting up a form for it has to know it. */
export type FormTable = Pick<Table, "id" | "name"> & {
  fields: Pick<
    Table["fields"][number],
    "id" | "name" | "type" | "asked" | "preset" | "demanded" | "options"
  >[];
};

/** What a form for a place on a page can be set up with, for whoever sees the base. Null for everybody else. */
export async function listFormTables(
  actor: Actor,
  baseId: string,
): Promise<FormTable[] | null> {
  if (!UUID.test(baseId)) return null;
  const read = (after: BaseTableCursor | null) =>
    listBaseTables(actor, baseId, { limit: 200, after });
  if (!(await read(null))) return null;
  const tables = await all(read);
  return Promise.all(
    tables.map(async ({ id: tableId, name }) => {
      const fields = await all((after: BaseFieldCursor | null) =>
        listBaseFields(actor, baseId, tableId, { limit: 200, after }),
      );
      return {
        id: tableId,
        name,
        fields: await Promise.all(
          fields.map(async (field) => {
            const { id, name, type } = field;
            const options = hasOptions(type)
              ? await all((after: BaseFieldOptionCursor | null) =>
                  listBaseFieldOptions(actor, baseId, tableId, id, {
                    limit: 200,
                    after,
                  }),
                )
              : [];
            return {
              ...{ id, name, type, ...formTraits(field, baseId) },
              options: options.map(({ id, name, color, icon, active }) => ({
                ...{ id, name, color, icon, active },
              })),
            };
          }),
        ),
      };
    }),
  );
}
