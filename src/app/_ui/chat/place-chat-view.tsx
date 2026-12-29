"use client";

import { useState } from "react";
import type { ChatChannel } from "./api";
import { ChannelView } from "./channel-view";
import { MaxFileBytes, useKeyboardRoom } from "./chat-frame";
import type { ChatAccount } from "./conversation-view";

/** The channel of a project or teamspace as one of the areas of the place. */
export function PlaceChatView({
  workspaceId,
  account,
  maxFileBytes,
  channel,
}: {
  workspaceId: string;
  account: ChatAccount;
  maxFileBytes: number;
  /** Null while the place has none that is switched on. */
  channel: ChatChannel | null;
}) {
  // Kept when the page is read again without it, so that the view itself says that the channel is gone.
  const [kept, setKept] = useState(channel);
  if (channel && channel.id !== kept?.id) setKept(channel);
  if (!kept) {
    return (
      <p role="status">
        Diesen Channel gibt es nicht mehr, oder du hast keinen Zugriff mehr auf
        ihn.
      </p>
    );
  }
  return (
    <MaxFileBytes value={maxFileBytes}>
      <Filled workspaceId={workspaceId} account={account} channel={kept} />
    </MaxFileBytes>
  );
}

function Filled({
  workspaceId,
  account,
  channel,
}: {
  workspaceId: string;
  account: ChatAccount;
  channel: ChatChannel;
}) {
  const room = useKeyboardRoom();
  return (
    <section
      ref={room}
      data-flush
      data-fill
      aria-label="Chat"
      className="bg-bg grid min-h-0 flex-1 grid-cols-[minmax(0,1fr)] grid-rows-[auto_minmax(0,1fr)] *:col-start-1! data-typing:fixed data-typing:inset-x-0 data-typing:top-(--seen-top) data-typing:z-20 data-typing:h-(--seen-height)! data-typing:min-h-0 data-typing:pt-[env(safe-area-inset-top)]"
    >
      <ChannelView
        key={channel.id}
        workspaceId={workspaceId}
        account={account}
        channel={channel}
        inPlace
      />
    </section>
  );
}
