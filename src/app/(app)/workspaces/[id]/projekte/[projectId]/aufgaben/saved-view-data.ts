import type { Actor } from "@/lib/auth/actor";
import { hasProjectPermission } from "@/lib/permissions";
import {
  listViews,
  resolveOptions,
  type SavedView,
  type ViewCursor,
} from "@/lib/views";
import { ignoredNotes, savedViewHref, type SavedViewItem } from "./saved-view";
import type { ViewOptions, ViewSource } from "./view-options";

async function allViews(actor: Actor, projectId: string) {
  const views: SavedView[] = [];
  let after: ViewCursor | null = null;
  do {
    const page = await listViews(actor, projectId, { limit: 100, after });
    if (!page) return views;
    views.push(...page.items);
    after = page.next;
  } while (after);
  return views;
}

/**
 * The saved views of a task page. A view in the address that the actor does not see, or that is
 * gone, is dropped from the options, without telling which of the two it is.
 */
export async function loadSavedViews(
  actor: Actor,
  workspaceId: string,
  projectId: string,
  source: ViewSource,
  asked: ViewOptions,
) {
  const items: SavedViewItem[] = (await allViews(actor, projectId)).map(
    ({ id, name, shared, canChange, version, presentation, ...view }) => {
      const { options, ignored } = resolveOptions(view.options, source);
      return {
        id,
        name,
        shared,
        canChange,
        version,
        href: savedViewHref(workspaceId, projectId, presentation, {
          ...options,
          view: id,
        }),
        ignored: ignoredNotes(ignored, source),
      };
    },
  );
  const open = items.some(({ id }) => id === asked.view);
  return {
    items,
    options: open ? asked : { ...asked, view: undefined },
    unavailable: asked.view !== undefined && !open,
    canShare: await hasProjectPermission(actor, projectId, "project.edit"),
  };
}
