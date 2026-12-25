import { NO_ANSWER } from "@/app/(app)/workspaces/[id]/projekte/[projectId]/aufgaben/detail/use-send";
import type { ShownObject } from "@/lib/pages/embeddable";
import type { Drop } from "../drag";
import { offerUndo } from "../undo";
import { embedAction, takeBackAction } from "./actions";
import { reachNote } from "./words";

/** Showing a board or a file on a page, by dropping it there or from its menu. */

const lost = () => ({ status: "refused" as const, message: NO_ANSWER });

/** Puts it at the end of the page, and says so with the way back. Gives why it was refused. */
export async function embed(
  pageId: string,
  { kind, id }: ShownObject,
): Promise<string | undefined> {
  const object = { kind, id };
  const answer = await embedAction(pageId, object).catch(lost);
  if (answer.status === "refused") return answer.message;
  const { name, page, blocks, reach } = answer;
  offerUndo({
    text: `„${name}“ in „${page}“ eingebettet.${reachNote(kind, reach)}`,
    undo: async () => {
      const back = await takeBackAction(pageId, object, blocks).catch(lost);
      if (back.status === "refused") {
        return { ok: false, message: back.message };
      }
      return {
        ok: true,
        message:
          back.status === "gone"
            ? `„${name}“ stand schon nicht mehr in „${page}“.`
            : `„${name}“ ist nicht mehr in „${page}“ eingebettet.`,
      };
    },
  });
}

/** The same for a drop, which has no other place for a refusal. */
export async function embedDropped(
  { zone }: Pick<Drop, "zone">,
  object: ShownObject,
): Promise<void> {
  if (zone?.kind !== "page") return;
  const refusal = await embed(zone.id, object);
  if (refusal !== undefined) offerUndo({ text: refusal });
}
