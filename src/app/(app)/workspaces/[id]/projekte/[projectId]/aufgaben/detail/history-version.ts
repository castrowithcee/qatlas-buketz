import type { Actor } from "@/lib/auth/actor";
import { listVersions, type HistoryEntry, type TaskVersion } from "@/lib/tasks";

/**
 * Which version a change of the description wrote. Entry and version are written in one
 * transaction: the entry carries its start, the version a moment in it.
 */
const TRANSACTION_MS = 60_000;

type Entry = Pick<HistoryEntry, "actor" | "createdAt" | "newValue">;

export function versionOfEntry(
  entry: Entry,
  versions: TaskVersion[],
): number | undefined {
  const written = Date.parse(entry.createdAt);
  const length = (entry.newValue as { length?: number } | null)?.length ?? 0;
  let number: number | undefined;
  for (const version of versions) {
    if (version.createdAt === null || !version.author) continue;
    const after = Date.parse(version.createdAt) - written;
    if (
      after >= 0 &&
      after < TRANSACTION_MS &&
      version.description.length === length &&
      version.author.tokenName === entry.actor.tokenName &&
      version.author.account?.id === entry.actor.account?.id &&
      (number === undefined || version.number < number)
    ) {
      number = version.number;
    }
  }
  return number;
}

/** The versions written since the oldest of the entries. */
export async function versionsSince(
  actor: Actor,
  taskId: string,
  entries: Entry[],
): Promise<TaskVersion[]> {
  if (entries.length === 0) return [];
  const oldest = Math.min(...entries.map((e) => Date.parse(e.createdAt)));
  const versions: TaskVersion[] = [];
  let after: number | null = null;
  do {
    const page = await listVersions(actor, taskId, {
      descending: true,
      limit: 50,
      after,
    });
    if (page.status !== "ok") break;
    versions.push(...page.items);
    const last = page.items.at(-1)?.createdAt;
    after = last && Date.parse(last) >= oldest ? page.next : null;
  } while (after !== null);
  return versions;
}
