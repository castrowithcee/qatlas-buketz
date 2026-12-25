import type { Actor } from "@/lib/auth/actor";
import {
  listBaseFields,
  listBaseTables,
  listBaseViews,
  type BaseFieldCursor,
  type BaseTableCursor,
  type BaseViewCursor,
} from "@/lib/bases";
import type { BaseViewPresentation } from "@/lib/bases/rules";
import { UUID } from "@/lib/bases/shared";
import { withActingAccount } from "@/lib/db";
import type { BaseFieldType } from "@/lib/fields/value";
import { listAppGrants, type AppGrant, type AppGrantCursor } from "./access";
import { isChangeable } from "./format";
import { reachOf } from "./read";

/** What the editor offers to set up a draft with, for those who manage the base, with a session. */

export type AppEditorOptions = {
  baseId: string;
  tables: {
    id: string;
    name: string;
    fields: {
      id: string;
      name: string;
      type: BaseFieldType;
      /** Whether an app can let it be changed at all. One that the draft uses in own is only read nevertheless. */
      editable: boolean;
      /** Of a link to entries the table it leads to. sameBase allows it as the way to the own entries. */
      link: { tableId: string; sameBase: boolean } | null;
    }[];
    /** The shared ones alone, others cannot be shown. */
    views: {
      id: string;
      name: string;
      presentation: BaseViewPresentation;
      /** A chart that is but one number. */
      isNumber: boolean;
    }[];
  }[];
  /** What visibleTo can name. */
  grants: AppGrant[];
};

async function all<T, C>(
  page: (after: C | null) => Promise<{ items: T[]; next: C | null } | null>,
): Promise<T[]> {
  const items: T[] = [];
  let after: C | null = null;
  do {
    const found: { items: T[]; next: C | null } | null = await page(after);
    if (!found) break;
    items.push(...found.items);
    after = found.next;
  } while (after);
  return items;
}

/** Null when the app is not there for the actor in this workspace. */
export async function getAppEditorOptions(
  actor: Actor,
  workspaceId: string,
  appId: string,
): Promise<AppEditorOptions | null> {
  if (actor.tokenId || !UUID.test(workspaceId) || !UUID.test(appId)) {
    return null;
  }
  const baseId = await withActingAccount(actor, async (client) => {
    const { rows } = await client.query<{ baseId: string }>(
      `SELECT base_id AS "baseId" FROM base_app
        WHERE id = $1 AND workspace_id = $2 AND deleted_at IS NULL`,
      [appId, workspaceId],
    );
    const found = rows[0]?.baseId;
    return found && (await reachOf(client, found)) === "manages" ? found : null;
  });
  if (!baseId) return null;
  const tables = await all((after: BaseTableCursor | null) =>
    listBaseTables(actor, baseId, { limit: 200, after }),
  );
  return {
    baseId,
    tables: await Promise.all(
      tables.map(async ({ id, name }) => {
        const fields = await all((after: BaseFieldCursor | null) =>
          listBaseFields(actor, baseId, id, { limit: 200, after }),
        );
        const views = await all((after: BaseViewCursor | null) =>
          listBaseViews(actor, baseId, id, { limit: 200, after }),
        );
        return {
          id,
          name,
          fields: fields.map(({ id, name, type, link }) => ({
            id,
            name,
            type,
            editable: isChangeable({ type }),
            link: link?.target
              ? {
                  tableId: link.target.tableId,
                  sameBase: link.target.baseId === baseId,
                }
              : null,
          })),
          views: views
            .filter(({ shared }) => shared)
            .map(({ id, name, presentation, options }) => ({
              id,
              name,
              presentation,
              isNumber:
                presentation === "chart" && options.chart?.kind === "number",
            })),
        };
      }),
    ),
    grants: await all(async (after: AppGrantCursor | null) => {
      const found = await listAppGrants(actor, baseId, appId, {
        limit: 200,
        after,
      });
      return found.status === "ok" ? found : null;
    }),
  };
}
