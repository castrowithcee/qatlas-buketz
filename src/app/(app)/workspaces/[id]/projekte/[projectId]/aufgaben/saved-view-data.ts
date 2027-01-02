import { ignoredNotes, type SavedViewItem } from "@/app/_ui/saved-view";
import type { Actor } from "@/lib/auth/actor";
import { projectPath } from "@/lib/auth/routes";
import { hasProjectPermission } from "@/lib/permissions";
import {
  listViews,
  resolveOptions,
  type SavedView,
  type ViewCursor,
} from "@/lib/views";
import { withPeopleOf } from "./list-data";
import {
  filterGroups,
  readView,
  savedViewHref,
  unknownFilters,
  type ViewSource,
} from "./view-options";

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
 * The saved views of a task page and the display it shows: the presentation of the address, else
 * that of the open view. A view the actor does not see, or that is gone, is dropped from the
 * options, without telling which of the two it is. The source comes back with everybody by whom these filter.
 */
export async function loadSavedViews(
  actor: Actor,
  workspaceId: string,
  projectId: string,
  offered: ViewSource,
  query: URLSearchParams,
) {
  const views = await allViews(actor, projectId);
  const source = await withPeopleOf(actor, offered, [
    query,
    ...views.map(({ options }) => options.filters),
  ]);
  const asked = readView(query, source);
  const items: SavedViewItem[] = views.map(
    ({ id, name, shared, canChange, version, presentation, ...view }) => {
      const { options, ignored } = resolveOptions(view.options, source);
      return {
        id,
        name,
        shared,
        canChange,
        version,
        presentation,
        href: savedViewHref(projectPath(workspaceId, projectId), {
          ...options,
          presentation,
          view: id,
        }),
        ignored: ignoredNotes(ignored, filterGroups(source)),
      };
    },
  );
  const open = items.find(({ id }) => id === asked.view);
  return {
    source,
    items,
    options: {
      ...asked,
      view: open?.id,
      presentation: asked.presentation ?? open?.presentation ?? "list",
    },
    unavailable: asked.view !== undefined && !open,
    ignored: ignoredNotes(unknownFilters(query, source), filterGroups(source)),
    canShare: await hasProjectPermission(actor, projectId, "project.edit"),
  };
}
