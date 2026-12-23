import type { ActorRef } from "@/app/_ui/actor";
import type { Actor } from "@/lib/auth/actor";
import { compareDocuments, type DiffBlock } from "@/lib/diff";
import {
  getTask,
  getVersion,
  listVersions,
  type TaskVersion,
} from "@/lib/tasks";
import { entryTime } from "./entry-time";

export const VERSIONS_PAGE = 20;

export type VersionItem = {
  number: number;
  /** Everybody who wrote it, nobody when that is not known. */
  actors: ActorRef[];
  createdAt: string | null;
  /** As shown. */
  time: string;
};

export type Against = "current" | "previous";

export type VersionView = VersionItem & {
  title: string;
  /** Markdown, untrusted. */
  description: string;
  /** The newest one, and nobody has written since. */
  isCurrent: boolean;
  /** Null without another version to compare with. */
  comparison: {
    against: Against;
    from: number;
    /** Null for what the task holds and no version yet. */
    to: number | null;
    titles: { from: string; to: string } | null;
    blocks: DiffBlock[];
  } | null;
  hasPrevious: boolean;
};

const item = ({ number, actors, createdAt }: TaskVersion): VersionItem => ({
  number,
  actors,
  createdAt,
  time: createdAt === null ? "Zeitpunkt unbekannt" : entryTime(createdAt),
});

const HELD = ["title", "description"] as const;
type Held = Partial<Pick<TaskVersion, (typeof HELD)[number]>>;
const isHeld = (version: TaskVersion, held: Held) =>
  HELD.every((field) => version[field] === held[field]);

/** A page of the versions, the newest first. Null without the right to read the history. */
export async function versionsPage(
  actor: Actor,
  taskId: string,
  after: number | null,
) {
  const [page, held] = await Promise.all([
    listVersions(actor, taskId, {
      descending: true,
      limit: VERSIONS_PAGE,
      after,
    }),
    getTask(actor, taskId, HELD),
  ]);
  if (page.status !== "ok" || !held) return null;
  const newest = after === null ? page.items[0] : undefined;
  return {
    /** The version that the task holds. Null when somebody has written since. */
    current: newest && isHeld(newest, held) ? newest.number : null,
    items: page.items.map(item),
    next: page.next === null ? null : String(page.next),
  };
}

/** One version and what differs. Null when it is not there or may not be seen. */
export async function versionView(
  actor: Actor,
  taskId: string,
  number: number,
  wanted: Against,
): Promise<VersionView | null> {
  const found = await getVersion(actor, taskId, number);
  if (found.status !== "ok") return null;
  const [held, newest, older] = await Promise.all([
    getTask(actor, taskId, HELD),
    listVersions(actor, taskId, { descending: true, limit: 1, after: null }),
    listVersions(actor, taskId, { descending: true, limit: 1, after: number }),
  ]);
  if (!held || newest.status !== "ok" || older.status !== "ok") return null;
  const version = found.version;
  const last = newest.items[0]!;
  const current = isHeld(last, held)
    ? last
    : { ...last, ...held, number: null };
  const previous = older.items[0];
  const isCurrent = current.number === number;
  const against =
    wanted === "current" && !isCurrent
      ? "current"
      : previous
        ? "previous"
        : null;
  let comparison: VersionView["comparison"] = null;
  if (against) {
    const [from, to] =
      against === "current" ? [version, current] : [previous!, version];
    // The title is compared on its own, so the description takes its place in the comparison.
    const text = ({ description }: Pick<TaskVersion, "description">) => ({
      title: description,
      body: "",
    });
    comparison = {
      against,
      from: from.number,
      to: to.number,
      titles:
        from.title === to.title ? null : { from: from.title, to: to.title },
      blocks: compareDocuments(text(from), text(to), {
        before: "",
        after: "",
      }).blocks,
    };
  }
  return {
    ...item(version),
    title: version.title,
    description: version.description,
    isCurrent,
    comparison,
    hasPrevious: previous !== undefined,
  };
}
