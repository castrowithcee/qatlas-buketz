import type { Actor } from "@/lib/auth/actor";
import { withActingAccount } from "@/lib/db";
import type { VersionConflict } from "@/lib/db/version";
import type { AdministrationDenied } from "@/lib/permissions";
import { selectTemplate, type Template } from "./read";
import { checkAbout, type InvalidTemplate } from "./save";
import { checkChange, lockTemplate } from "./shared";

/** Renaming, describing and deleting a template, for whoever saved it and who administers the workspace. */

export async function changeTemplate(
  actor: Actor,
  templateId: string,
  {
    version,
    ...change
  }: { version: number; name?: string; description?: string },
): Promise<
  | { status: "changed"; template: Template }
  | { status: AdministrationDenied }
  | InvalidTemplate
  | VersionConflict
> {
  const about = checkAbout(change);
  if (about.status !== "ok") return about;
  return withActingAccount(actor, async (client) => {
    const access = await checkChange(client, actor, templateId);
    if (access.status !== "ok") return access;
    const refused = await lockTemplate(client, templateId, version);
    if (refused) return refused;
    // What it has already is no change and adds no version.
    await client.query(
      `UPDATE template SET name = COALESCE($2, name), description = COALESCE($3, description)
        WHERE id = $1 AND (name <> COALESCE($2, name) OR description <> COALESCE($3, description))`,
      [templateId, about.name ?? null, about.description ?? null],
    );
    return {
      status: "changed" as const,
      template: (await selectTemplate(client, templateId))!,
    };
  });
}

/** For good, with its files. What was made of it stays. */
export function deleteTemplate(
  actor: Actor,
  templateId: string,
  version: number,
): Promise<
  { status: "deleted" } | { status: AdministrationDenied } | VersionConflict
> {
  return withActingAccount(actor, async (client) => {
    const access = await checkChange(client, actor, templateId);
    if (access.status !== "ok") return access;
    const refused = await lockTemplate(client, templateId, version);
    if (refused) return refused;
    await client.query("DELETE FROM template WHERE id = $1", [templateId]);
    return { status: "deleted" as const };
  });
}
