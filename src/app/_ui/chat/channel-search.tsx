import { useRouter } from "next/navigation";
import { useRef, useState } from "react";
import { SEARCH_PATH } from "@/lib/auth/routes";
import { isConversationKind } from "@/lib/chat/rules";
import { Avatar } from "../actor";
import { Icon } from "../icons";
import { CHANNEL, MESSAGES_TAB, searchQuery } from "../search/address";
import { authorOf, hitPath, sentText, type ShownHit } from "../search/hit";
import { Marked } from "../search/marked";
import type { ChatChannel } from "./api";
import { useToday } from "./conversation-view";
import {
  FindPopover,
  FoundLook,
  isFocusLost,
  type Found,
} from "./find-popover";
import { FindButton } from "./message-field";
import type { WorkspaceChat } from "./workspace-chat";

/** Finds a message of the channel or of one of its threads and leads to its place there. */
export function ChannelSearch({
  chat,
  channel,
  onAgain,
}: {
  chat: WorkspaceChat;
  channel: ChatChannel;
  /** The address names the picked message already, which may be out of sight by now. */
  onAgain: () => void;
}) {
  const router = useRouter();
  const today = useToday();
  const [isOpen, setOpen] = useState(false);
  const button = useRef<HTMLSpanElement>(null);
  const label = isConversationKind(channel.kind)
    ? "In dieser Unterhaltung suchen"
    : "In diesem Channel suchen";
  /** The whole search, which has filters and every hit. */
  const wholePath = (text: string) =>
    SEARCH_PATH +
    searchQuery({
      text,
      tab: MESSAGES_TAB,
      filters: { [CHANNEL]: [channel.id] },
      titleOnly: false,
    });

  const lookOf = (hit: ShownHit) => {
    const author = authorOf(hit);
    return (
      <FoundLook
        sign={<Avatar name={author.name} id={author.id} />}
        name={
          <span className="line-clamp-2">
            {hit.excerpt ? <Marked {...hit.excerpt} /> : "Ohne Text"}
          </span>
        }
        detail={[
          author.name,
          sentText(hit.message!.sentAt, today),
          ...(hit.message!.threadId ? ["im Thread"] : []),
        ].join(", ")}
      />
    );
  };
  async function find(text: string): Promise<Found<string>[]> {
    if (!text) return [];
    const { hits, hasMore } = await chat.api.find(channel.id, text);
    return [
      ...hits.map((hit) => ({
        id: hit.id,
        value: hitPath(hit)!,
        look: lookOf(hit),
      })),
      ...(hasMore
        ? [
            {
              id: "all",
              value: wholePath(text),
              look: (
                <FoundLook
                  sign={<Icon name="search" className="text-muted size-4" />}
                  name="Alle Treffer in der Suche"
                />
              ),
            },
          ]
        : []),
    ];
  }
  function close() {
    setOpen(false);
    if (isFocusLost()) button.current?.querySelector("button")?.focus();
  }

  return (
    <span ref={button} className="flex">
      <FindButton
        icon="search"
        label={label}
        isOpen={isOpen}
        onOpen={() => setOpen(true)}
        onClose={close}
      />
      {isOpen && (
        <FindPopover
          label={label}
          placeholder="Nachricht suchen"
          none={{
            found: "Nichts gefunden. Prüfe die Schreibweise.",
            yet: "Suche nach Wörtern aus Nachrichten und Threads.",
          }}
          find={find}
          actions={[
            {
              id: "filters",
              look: (
                <FoundLook
                  sign={<Icon name="search" className="text-muted size-4" />}
                  name="Mit Filtern suchen"
                  detail="Nach Person und Zeitraum"
                />
              ),
              act: () => router.push(wholePath("")),
            },
          ]}
          anchor={() => button.current!.getBoundingClientRect()}
          onPick={(path) => {
            const { pathname, search } = window.location;
            if (path === pathname + search) onAgain();
            else router.push(path);
          }}
          onClose={close}
        />
      )}
    </span>
  );
}
