import type { HistoryEntry, TaskVersion } from "@/lib/tasks";

/**
 * Which version an entry about title or description belongs to. Both are written in one
 * transaction: the entry carries its start, the version a moment in it.
 */
const TRANSACTION_MS = 60_000;

type Entry = Pick<HistoryEntry, "field" | "actor" | "createdAt" | "newValue">;

export function versionOfEntry(
  entry: Entry,
  versions: TaskVersion[],
): number | undefined {
  const written = Date.parse(entry.createdAt);
  const isOf = ({ title, description }: TaskVersion) =>
    entry.field === "description"
      ? description.length ===
        ((entry.newValue as { length?: number } | null)?.length ?? 0)
      : title === entry.newValue;
  let number: number | undefined;
  for (const version of versions) {
    if (version.createdAt === null || !version.author) continue;
    const after = Date.parse(version.createdAt) - written;
    if (
      after >= 0 &&
      after < TRANSACTION_MS &&
      isOf(version) &&
      version.author.tokenName === entry.actor.tokenName &&
      version.author.account?.id === entry.actor.account?.id &&
      (number === undefined || version.number < number)
    ) {
      number = version.number;
    }
  }
  return number;
}
