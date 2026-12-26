import { useEffect, useState } from "react";
import { followChanges, shownInBase, type Connection } from "../follow-changes";
import type { DraftSession } from "./session";

/** Lets the session load what others change in the draft and in what it is bound to. */
export function useLiveDraft(
  session: DraftSession,
  {
    workspaceId,
    baseId,
    appId,
  }: { workspaceId: string; baseId: string; appId: string },
): Connection {
  const [connection, setConnection] = useState<Connection>("ok");
  useEffect(() => {
    const isInBase = shownInBase(baseId);
    /** Of the draft, the latest one that was told. */
    let told = 0;
    let isOther = false;
    const following = followChanges({
      workspaceId,
      placeId: baseId,
      concerns(change) {
        if (!isInBase(change)) return false;
        const isDraft = change.type === "base_app_draft" && change.id === appId;
        if (isDraft && change.version) told = Math.max(told, change.version);
        else isOther = true;
        return true;
      },
      refresh() {
        // Without a word about what, anything may have passed unnoticed. The own changes are told as well.
        if (isOther || told === 0 || told > session.getVersion())
          session.load();
        told = 0;
        isOther = false;
        following.refreshed();
      },
      onConnection: setConnection,
    });
    return following.stop;
  }, [session, workspaceId, baseId, appId]);
  return connection;
}
