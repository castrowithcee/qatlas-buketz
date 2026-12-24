import type { ActorRef } from "@/app/_ui/actor";
import type {
  VersionOption,
  VersionPart,
} from "@/app/_ui/history/version-choice";
import type { Actor } from "@/lib/auth/actor";
import { compareDocuments, type DiffBlock } from "@/lib/diff";
import {
  getTask,
  getVersion,
  listVersions,
  type TaskVersion,
} from "@/lib/tasks";
import { entryTime } from "./entry-time";

const VERSIONS_PER_PART = 50;

/** What a version or the task itself says. */
export type TaskText = {
  /** Null for what the task holds and no version yet. */
  number: number | null;
  title: string;
  /** Markdown, untrusted. */
  description: string;
  /** Everybody who wrote it, nobody when that is not known. */
  actors: ActorRef[];
  /** As shown. */
  name: string;
};

const HELD = ["title", "description"] as const;
type Held = Pick<TaskVersion, (typeof HELD)[number]>;

const nameOf = ({ number, createdAt }: TaskVersion) =>
  `Fassung ${number}, ${createdAt === null ? "Zeitpunkt unbekannt" : entryTime(createdAt)}`;

export const versionOption = ({ number, name }: TaskText): VersionOption => ({
  id: String(number),
  name,
});

const textOf = (version: TaskVersion): TaskText => ({
  number: version.number,
  title: version.title,
  description: version.description,
  actors: version.actors,
  name: nameOf(version),
});

/** Versions to choose from, the newest first. Null without the right to read them. */
export async function versionOptions(
  actor: Actor,
  taskId: string,
  after: number | null,
): Promise<VersionPart | null> {
  const list = await listVersions(actor, taskId, {
    descending: true,
    limit: VERSIONS_PER_PART,
    after,
  });
  return list.status === "ok"
    ? {
        items: list.items.map((version) => versionOption(textOf(version))),
        next: list.next === null ? null : String(list.next),
      }
    : null;
}

/** The number of the version before another one, for null of the newest. */
export async function previousVersion(
  actor: Actor,
  taskId: string,
  before: number | null,
): Promise<number | undefined> {
  const list = await listVersions(actor, taskId, {
    descending: true,
    limit: 1,
    after: before,
  });
  return list.status === "ok" ? list.items[0]?.number : undefined;
}

/** One version. Null when it is not there or may not be seen. */
export async function versionText(
  actor: Actor,
  taskId: string,
  number: number,
): Promise<TaskText | null> {
  const found = await getVersion(actor, taskId, number);
  return found.status === "ok" ? textOf(found.version) : null;
}

/**
 * What the task holds: its newest version, or a text without a number when somebody has written
 * since. Null when it may not be seen.
 */
export async function currentText(
  actor: Actor,
  taskId: string,
): Promise<TaskText | null> {
  const [held, list] = await Promise.all([
    getTask(actor, taskId, HELD) as Promise<Held | null>,
    listVersions(actor, taskId, { descending: true, limit: 1, after: null }),
  ]);
  const newest = list.status === "ok" ? list.items[0] : undefined;
  if (!held || !newest) return null;
  return HELD.every((field) => newest[field] === held[field])
    ? textOf(newest)
    : {
        number: null,
        title: held.title,
        description: held.description,
        actors: [],
        name: "Jetziger Stand",
      };
}

/** What differs. The title is compared on its own. */
export function compareTexts(
  from: TaskText,
  to: TaskText,
): { titles: { from: string; to: string } | null; blocks: DiffBlock[] } {
  // The description takes the place of the title in the comparison.
  const text = ({ description }: TaskText) => ({
    title: description,
    body: "",
  });
  return {
    titles: from.title === to.title ? null : { from: from.title, to: to.title },
    blocks: compareDocuments(text(from), text(to), { before: "", after: "" })
      .blocks,
  };
}
