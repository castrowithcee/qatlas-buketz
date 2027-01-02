import { randomUUID } from "node:crypto";
import type { PoolClient } from "pg";
import { rotatingColor, type Color } from "@/lib/catalogs/rules";
import { isSymbolName } from "@/lib/symbols/library";
import { record } from "./definitions";

/** An option of a new field. Without a color it gets one in turn, without an icon it has none. */
export type NewFieldOption = {
  name: string;
  color?: Color;
  /** A name of the symbol library. */
  icon?: string | null;
};

export const isOptionIcon = (icon: string | null | undefined) =>
  icon == null || isSymbolName(icon);

/** Adds the options of a new field in their order. The caller has checked names and icons. */
export async function insertFieldOptions(
  client: PoolClient,
  workspaceId: string,
  projectId: string | null,
  fieldId: string,
  options: NewFieldOption[],
): Promise<void> {
  for (const [index, option] of options.entries()) {
    const id = randomUUID();
    await client.query(
      `INSERT INTO field_option (id, workspace_id, definition_id, name, color, icon, position)
       VALUES ($1, $2, $3, $4, $5, $6, $7)`,
      [
        id,
        workspaceId,
        fieldId,
        option.name,
        option.color ?? rotatingColor(index),
        option.icon ?? null,
        index + 1,
      ],
    );
    await record(client, "field_option", workspaceId, projectId, {
      id,
      version: 1,
    });
  }
}
