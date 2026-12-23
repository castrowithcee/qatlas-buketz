import type { ActorRef } from "@/app/_ui/actor";
import type { Actor } from "@/lib/auth/actor";
import { compareDocuments, type DiffBlock } from "@/lib/diff";
import { getVersion, listVersions, type TaskVersion } from "@/lib/tasks";
import { entryTime } from "./entry-time";

export const VERSIONS_PAGE = 20;

export type VersionItem = {
  number: number;
  author: ActorRef | null;
  createdAt: string | null;
  /** As shown. */
  time: string;
};

export type Against = "current" | "previous";

export type VersionView = VersionItem & {
  title: string;
  /** Markdown, untrusted. */
  description: string;
  /** The newest one, which the task holds. */
  isCurrent: boolean;
  /** Null without another version to compare with. */
  comparison: {
    against: Against;
    from: number;
    to: number;
    titles: { from: string; to: string } | null;
    blocks: DiffBlock[];
  } | null;
  hasPrevious: boolean;
};

const item = ({ number, author, createdAt }: TaskVersion): VersionItem => ({
  number,
  author,
  createdAt,
  time: createdAt === null ? "Zeitpunkt unbekannt" : entryTime(createdAt),
});

/** A page of the versions, the newest first. Null without the right to read the history. */
export async function versionsPage(
  actor: Actor,
  taskId: string,
  after: number | null,
) {
  const page = await listVersions(actor, taskId, {
    descending: true,
    limit: VERSIONS_PAGE,
    after,
  });
  if (page.status !== "ok") return null;
  return {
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
  const [newest, older] = await Promise.all([
    listVersions(actor, taskId, { descending: true, limit: 1, after: null }),
    listVersions(actor, taskId, { descending: true, limit: 1, after: number }),
  ]);
  if (newest.status !== "ok" || older.status !== "ok") return null;
  const version = found.version;
  const current = newest.items[0]!;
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
    const text = ({ description }: TaskVersion) => ({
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
