import { createHash } from "node:crypto";
import type { PoolClient } from "pg";
import type { Actor } from "@/lib/auth/actor";
import { withActingAccount } from "@/lib/db";
import type { AdministrationDenied } from "@/lib/permissions";
import { deniedFor } from "@/lib/workspaces/trash";
import { BUILT_INS, type BuiltIn } from "./index";

/**
 * The templates that come with the app as those of a workspace: whoever sees the saved ones of the same kind sees them
 * too, unless the workspace has switched them off.
 */

/**
 * By which id a workspace has the built-in template. It is another one in each, since the id of a template also tells
 * its workspace, as with a saved one.
 */
export function builtInTemplateId(
  workspaceId: string,
  { id }: Pick<BuiltIn, "id">,
): string {
  const hex = createHash("sha256")
    .update(`${workspaceId.toLowerCase()} ${id}`)
    .digest("hex");
  // Version 8 is the one for ids that somebody makes in a way of their own.
  return [
    ...[hex.slice(0, 8), hex.slice(8, 12), `8${hex.slice(13, 16)}`],
    ...[`8${hex.slice(17, 20)}`, hex.slice(20, 32)],
  ].join("-");
}

/** Null when it is none, when the actor does not see it or when the workspace has switched it off. */
export async function findBuiltIn(
  client: PoolClient,
  templateId: string,
): Promise<{ workspaceId: string; template: BuiltIn } | null> {
  const wanted = templateId.toLowerCase();
  const { rows } = await client.query<{ id: string }>(
    "SELECT id FROM workspace",
  );
  for (const { id: workspaceId } of rows) {
    const template = BUILT_INS.find(
      (it) => builtInTemplateId(workspaceId, it) === wanted,
    );
    if (!template) continue;
    const found = await client.query<{ sees: boolean }>(
      `SELECT app.sees_template($1, $2) AND NOT EXISTS (
                SELECT 1 FROM built_in_template_off o WHERE o.workspace_id = $1 AND o.template_id = $3) AS sees`,
      [workspaceId, template.kind, template.id],
    );
    return found.rows[0]!.sees ? { workspaceId, template } : null;
  }
  return null;
}

export type BuiltInSwitch = Omit<BuiltIn, "parts" | "version"> & {
  isOn: boolean;
};

/** All of them for whoever administers the settings of the workspace, also those that are off. */
export function listBuiltInSwitches(
  actor: Actor,
  workspaceId: string,
): Promise<
  | { status: "ok"; templates: BuiltInSwitch[] }
  | { status: AdministrationDenied }
> {
  return withActingAccount(actor, async (client) => {
    const denied = await deniedFor(client, actor, workspaceId);
    if (denied) return { status: denied };
    const { rows } = await client.query<{ id: string }>(
      "SELECT template_id AS id FROM built_in_template_off WHERE workspace_id = $1",
      [workspaceId],
    );
    const off = new Set(rows.map(({ id }) => id));
    return {
      status: "ok" as const,
      templates: BUILT_INS.map(({ id, kind, name, description }) => ({
        ...{ id, kind, name, description },
        isOn: !off.has(id),
      })),
    };
  });
}

/** id: the one of listBuiltInSwitches. What was made of the template stays. */
export function switchBuiltIn(
  actor: Actor,
  workspaceId: string,
  { id, isOn }: { id: string; isOn: boolean },
): Promise<{
  status: "changed" | "unknown_template" | AdministrationDenied;
}> {
  return withActingAccount(actor, async (client) => {
    const denied = await deniedFor(client, actor, workspaceId);
    if (denied) return { status: denied };
    if (!BUILT_INS.some((it) => it.id === id)) {
      return { status: "unknown_template" as const };
    }
    await client.query("SELECT app.switch_built_in_template($1, $2, $3)", [
      ...[workspaceId, id, isOn],
    ]);
    return { status: "changed" as const };
  });
}
