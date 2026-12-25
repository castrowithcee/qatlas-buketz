import { addOpenPage } from "../open-pages";
import type { DraftSession } from "./session";

/**
 * The drafts that this tab edits, and those it has left before they were saved. Opened again, such a one goes on where
 * it was.
 */

type Open = { session: DraftSession; isShown: boolean; end: () => void };
const drafts = new Map<string, Open>();

const keyOf = (accountId: string, appId: string) => `${accountId}:${appId}`;

export const leftDraft = (accountId: string, appId: string) =>
  drafts.get(keyOf(accountId, appId))?.session;

/** Gives up what is not saved. */
export const dropDraft = (accountId: string, appId: string) =>
  drafts.get(keyOf(accountId, appId))?.end();

/** While the draft is shown. The returned function ends that, and the session once it is saved. */
export function showDraft(
  accountId: string,
  { baseId, appId }: { baseId: string; appId: string },
  session: DraftSession,
): () => void {
  const key = keyOf(accountId, appId);
  let open = drafts.get(key);
  if (open?.session !== session) {
    open?.end();
    const detach = session.attach();
    const drop = async () => end();
    const removeOpenPage = addOpenPage({
      accountId,
      placeId: baseId,
      name: `app:${appId}`,
      lose: drop,
      isOnlyHere: () => !session.getState().isSaved,
      forget: drop,
    });
    const unsubscribe = session.subscribe(() => endOnceSaved());
    const now: Open = { session, isShown: true, end };
    const endOnceSaved = () => {
      const { isSaved, isGone } = session.getState();
      if (!now.isShown && (isSaved || isGone)) end();
    };
    function end() {
      if (drafts.get(key) === now) drafts.delete(key);
      unsubscribe();
      removeOpenPage();
      detach();
    }
    drafts.set(key, now);
    open = now;
  }
  open.isShown = true;
  const shown = open;
  return () => {
    // Given up by whoever leaves.
    if (drafts.get(key) !== shown) return;
    shown.isShown = false;
    session.save();
    const { isSaved, isGone } = session.getState();
    if (isSaved || isGone) shown.end();
  };
}
