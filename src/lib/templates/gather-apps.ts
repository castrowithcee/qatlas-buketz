import type { PoolClient } from "pg";
import { selectDraft } from "@/lib/apps/read";
import { loadAppSource } from "@/lib/apps/source";
import { appWithoutFixed, appWithoutGaps } from "./app-structure";
import type { ComparedFields } from "./base-structure";
import type { GatherRefusal } from "./gather";
import type { AppPart } from "./parts";
import { TEMPLATE_MAX_APPS, type Omitted } from "./rules";

/**
 * Reads the drafts of the apps of a base, which only those who manage it see. Publications, address, access, protection
 * against bots and links for guests stay out, they lie beside the draft and nothing here asks for them.
 */
export async function gatherApps(
  client: PoolClient,
  baseId: string,
  {
    ids,
    gone,
    fields,
    inside,
  }: {
    /** Of all tables, fields, options, views, rules and entries that come along. */
    ids: ReadonlyMap<string, string>;
    /** Fields that come as texts. */
    gone: ReadonlySet<string>;
    fields: ComparedFields;
    /** The link fields that lead to tables of the base. */
    inside: ReadonlySet<string>;
  },
): Promise<
  { status: "ok"; parts: AppPart[]; omitted: Omitted[] } | GatherRefusal
> {
  const { rows } = await client.query<{
    id: string;
    name: string;
    description: string;
    icon: string | null;
    color: string | null;
  }>(
    "SELECT id, name, description, icon, color FROM base_app WHERE base_id = $1 ORDER BY position, id LIMIT $2",
    [baseId, TEMPLATE_MAX_APPS + 1],
  );
  if (rows.length > TEMPLATE_MAX_APPS) return { status: "too_many_apps" };
  const coming = <V>(all: ReadonlyMap<string, V>) =>
    new Map(Array.from(all).filter(([id]) => ids.has(id)));
  const parts: AppPart[] = [];
  const omitted: Omitted[] = [];
  for (const { id, name, description, icon, color } of rows) {
    const draft = await selectDraft(client, baseId, id);
    if (!draft) continue;
    const { app, gaps } = appWithoutFixed(draft.document, fields, inside, ids);
    const source = await loadAppSource(client, baseId, id, [app]);
    const { views, rules, entries } = source;
    const kept = appWithoutGaps(
      { name, app },
      {
        ...source,
        ...{ views: coming(views), rules: coming(rules) },
        entries: coming(entries),
      },
      gone,
      gaps,
    );
    omitted.push(...kept.omitted);
    if (!kept.app) continue;
    parts.push({
      ...{ kind: "base_app", id, parentId: baseId, title: name, description },
      symbol:
        icon === null && color === null
          ? null
          : { icon, color, showsImage: false, image: null },
      app: kept.app,
    });
  }
  return { status: "ok", parts, omitted };
}
