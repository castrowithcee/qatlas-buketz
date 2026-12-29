import { isDeepStrictEqual } from "node:util";
import { entryTime } from "@/app/(app)/workspaces/[id]/projekte/[projectId]/aufgaben/detail/entry-time";
import type { Actor } from "@/lib/auth/actor";
import { getWorkspaceCatalogs } from "@/lib/catalogs";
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
import { labelChanges } from "./page-comparison";
import { versionName } from "./page-version-meta";

const VERSIONS_PER_PART = 50;

export type LabelName = (id: string) => string;

/** Names of all labels of the workspace, inactive ones too: an old version may have one. */
export async function labelNames(
  actor: Actor,
  workspaceId: string,
): Promise<LabelName> {
  const workspace = await getWorkspaceCatalogs(actor, workspaceId);
  const names = new Map(
    workspace?.catalogs.labels.map(({ id, name }) => [id, name]),
  );
  return (id) => names.get(id) ?? "Unbekannt";
}

/** "das Etikett „A“" or "die Etiketten „A“, „B“". */
export const labelsText = (names: string[]) =>
  `${names.length === 1 ? "das Etikett" : "die Etiketten"} „${names.join("“, „")}“`;

/** Not the first entry, but what was before belongs to the history of another place. */
const isCut = ({ isFirst, before }: PageHistoryEntry) =>
  !isFirst && before === null;

export function pageHistoryItem(
  entry: PageHistoryEntry,
  labelName: LabelName,
  filter: HistoryFilter = null,
): HistoryItem {
  const { number, title, labels, before } = entry;
  const { hasContent, isFirst, reason } = entry;
  const done: string[] = [];
  if (isFirst) done.push("die Seite angelegt");
  else if (hasContent) done.push("die Seite bearbeitet");
  else if (isCut(entry)) done.push("den Titel oder die Etiketten geändert");
  if (before && before.title !== title) {
    done.push(`den Titel von „${before.title}“ auf „${title}“ geändert`);
  }
  const { added, removed } = labelChanges(before?.labels ?? labels, labels);
  if (added.length > 0) {
    done.push(`${labelsText(added.map(labelName))} hinzugefügt`);
  }
  if (removed.length > 0) {
    done.push(`${labelsText(removed.map(labelName))} entfernt`);
  }
  if (before && !isDeepStrictEqual(before.customFields, entry.customFields)) {
    done.push("Eigenschaften geändert");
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
  const labelName = list.items.some(
    ({ before, labels }) => before && before.labels.join() !== labels.join(),
  )
    ? await labelNames(actor, workspaceId)
    : () => "";
  return {
    items: list.items.map((entry) => pageHistoryItem(entry, labelName, about)),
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
