import { entryTime } from "@/app/(app)/workspaces/[id]/projekte/[projectId]/aufgaben/detail/entry-time";
import type { Actor } from "@/lib/auth/actor";
import { listCatalogPage } from "@/lib/catalogs";
import {
  listPageHistory,
  listPageVersions,
  type PageHistoryEntry,
  type PageVersion,
} from "@/lib/pages";
import {
  HISTORY_PAGE,
  type HistoryFilter,
  type HistoryItem,
  type HistoryPart,
} from "./history/items";
import type { VersionOption, VersionPart } from "./history/version-choice";
import { versionName } from "./page-version-meta";

const VERSIONS_PER_PART = 50;

export type TypeName = (id: string) => string;

/** Names of all page types of the workspace, inactive ones too: an old version may have one. */
export async function typeNames(
  actor: Actor,
  workspaceId: string,
): Promise<TypeName> {
  // shortcut: one page of the catalog, load more once a workspace has over 1000 page types.
  const catalog = await listCatalogPage(actor, workspaceId, "page-types", {
    limit: 1000,
    after: null,
  });
  const names = new Map(catalog?.items.map(({ id, name }) => [id, name]));
  return (id) => names.get(id) ?? "Unbekannter Typ";
}

/** Not the first entry, but what was before belongs to the history of another place. */
const isCut = ({ isFirst, before }: PageHistoryEntry) =>
  !isFirst && before === null;

const isRetyped = ({ type, before }: PageHistoryEntry) =>
  before !== null && before.type !== type;

export function pageHistoryItem(
  entry: PageHistoryEntry,
  typeName: TypeName,
  filter: HistoryFilter = null,
): HistoryItem {
  const { number, title, type, before, hasContent, isFirst, reason } = entry;
  const done: string[] = [];
  if (isFirst) done.push("die Seite angelegt");
  else if (hasContent) done.push("die Seite bearbeitet");
  else if (isCut(entry)) done.push("den Titel oder den Typ geändert");
  if (before && before.title !== title) {
    done.push(`den Titel von „${before.title}“ auf „${title}“ geändert`);
  }
  if (before && before.type !== type) {
    done.push(
      `den Typ von „${typeName(before.type)}“ auf „${typeName(type)}“ geändert`,
    );
  }
  return {
    id: String(number),
    kind: filter ?? (hasContent || isFirst ? "content" : "details"),
    at: entry.createdAt,
    actors: entry.actors,
    text: `hat ${done.join(" und ")}`,
    note:
      reason === "change"
        ? undefined
        : entry.name === null
          ? versionName(entry)
          : `Von Hand gesichert: ${entry.name}`,
    version: hasContent ? number : undefined,
    alone: isFirst || reason === "requested",
  };
}

/** A part of what was changed on a page, the newest first. Null without the right to read it. */
export async function pageHistory(
  actor: Actor,
  workspaceId: string,
  pageId: string,
  filter: HistoryFilter,
  after: number | null,
): Promise<HistoryPart | null> {
  const about = filter === "content" || filter === "details" ? filter : null;
  const list = await listPageHistory(actor, pageId, {
    limit: HISTORY_PAGE,
    after,
    about: about ?? undefined,
  });
  if (list.status !== "ok") return null;
  const typeName = list.items.some(isRetyped)
    ? await typeNames(actor, workspaceId)
    : (id: string) => id;
  return {
    items: list.items.map((entry) => pageHistoryItem(entry, typeName, about)),
    next: list.next === null ? null : String(list.next),
  };
}

export const versionOption = (version: PageVersion): VersionOption => ({
  id: String(version.number),
  name: `${entryTime(version.createdAt)}, ${versionName(version)}`,
});

/** Versions to choose from, the newest first. Null without the right to read them. */
export async function versionOptions(
  actor: Actor,
  pageId: string,
  after: number | null,
): Promise<(VersionPart & { hidden: boolean }) | null> {
  const list = await listPageVersions(actor, pageId, {
    descending: true,
    limit: VERSIONS_PER_PART,
    after,
  });
  return list.status === "ok"
    ? {
        items: list.items.map(versionOption),
        next: list.next === null ? null : String(list.next),
        hidden: list.hidden,
      }
    : null;
}
