import type { UndoOffer } from "@/app/_ui/undo";
import type { BaseEntry } from "@/lib/bases";
import {
  moveEntryAction,
  type EntryMove,
  type EntryMoved,
} from "../../../entry-actions";
import { sameTexts, textsOf } from "./entry-text";
import { NO_ANSWER } from "./field-files";
import type { Lane } from "./lanes";
import type { TablePlace } from "./types";

/**
 * Brings an entry to a column of a board, and with `after` directly behind another entry, null for the front.
 * Based on the entry as the person saw it, so that nothing somebody else did meanwhile is lost.
 */
export async function moveEntry(
  { workspaceId, baseId, tableId }: TablePlace,
  /** What the columns stand for. */
  fieldId: string,
  entry: BaseEntry,
  /** Of the entry, for the messages. */
  name: string,
  to: Pick<Lane, "name" | "texts">,
  after: string | null | undefined,
  /** Called with the entry as it is once it was taken back, before that is said. */
  onBack: (entry: BaseEntry) => Promise<void>,
): Promise<{ refused: string } | { entry: BaseEntry; offer: UndoOffer }> {
  const send = (move: EntryMove): Promise<EntryMoved> =>
    moveEntryAction(
      { workspaceId, baseId, tableId, entryId: entry.id },
      move,
    ).catch(() => ({ status: "refused", message: NO_ANSWER }));
  const before = textsOf(entry.values[fieldId]);
  const texts = to.texts ?? before;
  const isElsewhere = !sameTexts(before, texts);
  const valuesOf = (value: string[]) =>
    isElsewhere ? { [fieldId]: value } : {};
  const answer = await send({
    version: entry.version,
    values: valuesOf(texts),
    after,
  });
  if (answer.status === "refused") return { refused: answer.message };
  const { entry: moved, behind } = answer;
  return {
    entry: moved,
    offer: {
      text: isElsewhere
        ? `„${name}“ liegt jetzt in „${to.name}“.`
        : `„${name}“ verschoben.`,
      async undo() {
        const back = await send({
          version: moved.version,
          values: valuesOf(before),
          after: behind,
        });
        if (back.status === "refused") {
          return { ok: false, message: back.message };
        }
        await onBack(back.entry);
        return {
          ok: true,
          message: `„${name}“ steht wieder an der alten Stelle.`,
        };
      },
    },
  };
}
