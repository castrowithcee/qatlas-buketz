import { getTimeZone } from "@/lib/accounts/time-zone";
import type { Actor } from "@/lib/auth/actor";
import {
  getInstructions,
  listInstructionsVersions,
  type InstructionsTarget,
} from "@/lib/instructions";
import type { InstructionsView, VersionRows } from "./view";

const PAGE = 10;

/** Null without the right to see them. */
export async function loadVersionRows(
  actor: Actor,
  target: InstructionsTarget,
  after: number | null,
): Promise<VersionRows | null> {
  const [found, timeZone] = await Promise.all([
    listInstructionsVersions(actor, target, { limit: PAGE, after }),
    getTimeZone(actor),
  ]);
  if (found.status !== "ok") return null;
  const date = new Intl.DateTimeFormat("de-DE", {
    dateStyle: "medium",
    timeStyle: "short",
    timeZone,
  });
  return {
    items: found.items.map(({ number, author, createdAt }) => ({
      id: String(number),
      number,
      author: author?.name ?? "Gelöschtes Konto",
      createdAt: date.format(new Date(createdAt)),
    })),
    next: found.next === null ? null : String(found.next),
  };
}

/** Null for what the actor may not read. */
export async function loadInstructions(
  actor: Actor,
  target: InstructionsTarget,
): Promise<InstructionsView | null> {
  const found = await getInstructions(actor, target);
  if (found.status !== "ok") return null;
  const { text, version } = found.instructions;
  return {
    accountId: actor.accountId,
    target,
    text,
    version,
    changeDenied: found.changeDenied,
    versions:
      found.seesVersions && version > 0
        ? await loadVersionRows(actor, target, null)
        : null,
  };
}
