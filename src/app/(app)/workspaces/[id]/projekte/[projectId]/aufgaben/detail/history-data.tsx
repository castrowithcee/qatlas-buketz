import {
  HISTORY_PAGE,
  mergeSources,
  numberOf,
  readCursors,
  startOf,
  type Cursors,
  type HistoryEntry,
  type HistoryFilter,
  type HistoryItem,
  type HistoryPart,
  type SourcePart,
} from "@/app/_ui/history/items";
import type { Actor } from "@/lib/auth/actor";
import {
  listNamedHistory,
  listVersions,
  type HistoryEntry as TaskEntry,
  type HistoryNames,
  type TaskVersion,
} from "@/lib/tasks";
import { commentPage, type CommentItem } from "@/app/_ui/comments/comment-data";
import { SafeMarkdown } from "../markdown";
import { taskComments } from "./comment-data";
import { historyText } from "./history-text";
import { versionOfEntry } from "./history-version";
import { isTaskId } from "./task-id";

/** Entries about the text of a task, and about the task as a whole. */
const CONTENT = new Set(["created", "title", "description"]);
const ALONE = new Set(["created", "deleted", "restored"]);

/**
 * How many versions are read once more: one of them may belong to an entry of the next part, because
 * a version is a little newer than its entry.
 */
const VERSIONS_AGAIN = 5;

const versionId = (number: number) => `version-${number}`;

function entryItem(
  entry: TaskEntry,
  names: HistoryNames,
  versions: TaskVersion[],
  showIds: boolean,
): HistoryItem {
  if (entry.hidden) return { id: entry.id, isHidden: true };
  const isContent = CONTENT.has(entry.field);
  const number = isContent ? versionOfEntry(entry, versions) : undefined;
  const version = versions.find((it) => it.number === number);
  return {
    id: entry.id,
    kind: isContent ? "content" : "details",
    at: entry.createdAt,
    // The entry only names who wrote last.
    actors:
      version && version.actors.length > 1
        ? version.actors
        : [{ ...entry.actor, byRule: entry.automation !== null }],
    text: historyText(entry, names, showIds),
    version: number,
    replaces: number === undefined ? undefined : versionId(number),
    alone: ALONE.has(entry.field),
  };
}

const versionItem = ({
  number,
  actors,
  author,
  createdAt,
}: TaskVersion): HistoryEntry => ({
  id: versionId(number),
  kind: "content",
  at: createdAt,
  actors: actors.length > 0 ? actors : author ? [author] : [],
  text: "hat Titel oder Beschreibung bearbeitet",
  version: number,
});

function commentEntry(comment: CommentItem): HistoryEntry {
  const { id, author, createdAt, body, edited } = comment;
  const isImported = author.type === "import";
  return {
    id,
    kind: "comments",
    at: createdAt,
    actors: [
      isImported
        ? { type: "account", tokenName: null, account: { name: author.name } }
        : author,
    ],
    text: "hat kommentiert",
    note: isImported
      ? "Importierter Kommentar"
      : body !== null && edited
        ? "Bearbeitet"
        : undefined,
    body:
      body === null ? (
        "Kommentar gelöscht."
      ) : (
        <SafeMarkdown
          mentions={comment.mentions}
          titles={comment.references}
          previews={comment.previews}
        >
          {body}
        </SafeMarkdown>
      ),
  };
}

/** Of the same moment a version comes before its entry, which then takes its place. */
const SOURCES = {
  versions: (value: string) => numberOf(value) !== null,
  comments: isTaskId,
  entries: isTaskId,
};
type Source = keyof typeof SOURCES;

const BEGIN: Record<NonNullable<HistoryFilter> | "all", Cursors> = {
  all: { versions: null, comments: null, entries: null },
  content: { versions: null, entries: null },
  details: { entries: null },
  comments: { comments: null },
};

/**
 * A part of everything that was done with a task, the newest first: its history, its versions and
 * its comments. `after` is `next` of another part. Null when it cannot be read. The caller has
 * checked the right to the history, comments alone do not need it.
 */
export async function taskHistory(
  actor: Actor,
  taskId: string,
  filter: HistoryFilter,
  after: string | null,
  showIds = true,
): Promise<HistoryPart | null> {
  const from =
    after === null ? BEGIN[filter ?? "all"] : readCursors(after, SOURCES);
  if (!from) return null;
  const start = {
    versions: startOf(from.versions ?? null),
    comments: startOf(from.comments ?? null),
    entries: startOf(from.entries ?? null),
  };
  const number = numberOf(start.versions.after);
  const before =
    number !== null && start.versions.including ? number + 1 : number;
  const [versions, comments, entries] = await Promise.all([
    "versions" in from
      ? listVersions(actor, taskId, {
          descending: true,
          limit: HISTORY_PAGE + VERSIONS_AGAIN,
          after: before === null ? null : before + VERSIONS_AGAIN,
        })
      : null,
    "comments" in from
      ? commentPage(taskComments(actor, taskId), start.comments)
      : undefined,
    "entries" in from
      ? listNamedHistory(actor, taskId, {
          descending: true,
          limit: HISTORY_PAGE,
          ...start.entries,
          about:
            filter === "content" || filter === "details" ? filter : undefined,
        })
      : null,
  ]);
  if (versions && versions.status !== "ok") return null;
  if (comments === null) return null;
  if (entries && entries.status !== "ok") return null;

  const parts: Partial<Record<Source, SourcePart>> = {};
  if (versions) {
    parts.versions = {
      entries: versions.items
        .filter(({ number }) => before === null || number < before)
        .map((version) => ({
          at: version.createdAt,
          cursor: String(version.number),
          item: versionItem(version),
        })),
      hasMore: versions.next !== null,
    };
  }
  if (comments) {
    parts.comments = {
      entries: comments.items.map((comment) => ({
        at: comment.createdAt,
        cursor: comment.id,
        item: commentEntry(comment),
      })),
      hasMore: comments.next !== null,
    };
  }
  if (entries) {
    parts.entries = {
      entries: entries.items.map((entry) => ({
        at: entry.createdAt,
        cursor: entry.id,
        item: entryItem(
          entry,
          entries,
          versions ? versions.items : [],
          showIds,
        ),
      })),
      hasMore: entries.next !== null,
    };
  }
  return mergeSources(parts as Record<string, SourcePart>, from);
}
