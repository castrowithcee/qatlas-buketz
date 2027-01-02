"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
  type RefObject,
} from "react";
import {
  chatChannelPath,
  chatPath,
  placeChatPath,
  placeHomePath,
} from "@/lib/auth/routes";
import { Avatar } from "../actor";
import { Button, buttonClass } from "../button";
import { Icon } from "../icons";
import { isPlainClick } from "../item-view";
import { OfferedTexts, UNAVAILABLE, type OwnText } from "../own-text";
import { PageHeader } from "../page-header";
import { PHONE } from "../touch";
import { useMedia } from "../use-media";
import { AgentMark, AgentState } from "./agent-state";
import type { ChatChannel } from "./api";
import { isMember, NO_CHANNELS } from "./channel-list";
import { ChannelMenu } from "./channel-menu";
import { ChannelSearch } from "./channel-search";
import { useShowOpened } from "./chat-frame";
import { memberCountText } from "./chat-text";
import {
  ConversationView,
  useConversation,
  UUID,
  type ChatAccount,
} from "./conversation-view";
import { toShown } from "./message-text";
import { useThreadAddress } from "./thread-address";
import { NO_ROOM_BESIDE, ThreadView } from "./thread-view";
import { chatOf, type WorkspaceChat } from "./workspace-chat";

/** Beside the list of channels, from its second row on. */
export const CHAT_CONTENT = "row-start-2 min-h-0 min-w-0 md:col-start-2";

export function ChatHead({
  detail,
  ...header
}: Parameters<typeof PageHeader>[0] & {
  /** A line below the title, cut where there is no room. */
  detail?: string;
}) {
  return (
    <div className="border-line col-span-full row-start-1 border-b px-4 py-1 md:px-6 md:py-2.5">
      <PageHeader {...header} />
      {detail && <p className="text-muted truncate text-sm">{detail}</p>}
    </div>
  );
}

/** One channel with its messages, and beside it the thread in the address. Give it the id of the channel as its key. */
export function ChannelView({
  workspaceId,
  account,
  channel: first,
  messageId = null,
  onLeave,
  inPlace = false,
}: {
  workspaceId: string;
  account: ChatAccount;
  /** As it was when the page was made. */
  channel: ChatChannel;
  /** The message to begin with. */
  messageId?: string | null;
  /** What leads on once the channel is gone, for a page that has no address of its own for it. */
  onLeave?: () => void;
  /** Below the head of its project or teamspace, which already names where it is. */
  inPlace?: boolean;
}) {
  const chat = chatOf(workspaceId, account.id);
  const list = useSyncExternalStore(
    chat.channels.subscribe,
    chat.channels.snapshot,
    () => NO_CHANNELS,
  );
  const { byId, connection } = list;
  // Before it is opened, which ends that.
  const [takesFocus] = useState(() => chat.isToWrite(first.id));
  const router = useRouter();
  const [problem, setProblem] = useState<string | null>(null);
  const [jumps, setJumps] = useState(0);
  const channel = byId.get(first.id) ?? first;
  const partner = channel.person ?? channel.agent;
  const agent = channel.agent && !channel.agent.deleted ? channel.agent : null;
  const wanted = messageId !== null && UUID.test(messageId) ? messageId : null;
  const { conversation, state } = useConversation(chat, first.id, () =>
    chat.open(channel, { messageId: wanted }),
  );
  useShowOpened(first.id);
  // The page was made with what the server knew then.
  useEffect(() => chat.running.learn(first), [chat, first]);
  const { place } = first;
  const path =
    inPlace && place
      ? placeChatPath(workspaceId, place)
      : chatChannelPath(workspaceId, first.id);
  const thread = useThreadAddress(path);
  const { threadId } = thread;
  const isPhone = useMedia(PHONE);
  const hasNoRoom = useMedia(NO_ROOM_BESIDE);
  const area = useRef<HTMLDivElement>(null);
  useFocusBack(area, threadId);

  // Lost is the whole workspace, after which nobody tells of the channel any more.
  if (state.status === "gone" || connection === "lost") {
    return (
      <GoneChannel
        chat={chat}
        workspaceId={workspaceId}
        channelId={first.id}
        onLeave={onLeave}
        inPlace={inPlace}
      />
    );
  }
  const search = (
    <ChannelSearch
      chat={chat}
      channel={channel}
      onAgain={() => setJumps((count) => count + 1)}
    />
  );
  const menu = (
    <ChannelMenu
      chat={chat}
      channel={channel}
      accountId={account.id}
      isMember={isMember(list)}
      onProblem={setProblem}
      onGone={() => {
        chat.drop(channel.id);
        if (onLeave) onLeave();
        else router.push(chatPath(workspaceId));
      }}
    />
  );
  return (
    <>
      {isPhone && threadId ? (
        <ChatHead
          key="thread"
          level={inPlace ? 2 : 1}
          title="Thread"
          detail={`${partner ? "Mit" : "In"} ${channel.name}`}
          back={{
            href: path,
            label: "Zurück zum Channel",
            onClick(event) {
              if (!isPlainClick(event)) return;
              event.preventDefault();
              thread.close();
            },
          }}
        />
      ) : inPlace ? (
        <div className="border-line col-span-full row-start-1 flex min-h-12 items-center gap-2 border-b px-4 py-1 md:px-6">
          <Icon name="hash" className="text-muted size-[1.125rem] shrink-0" />
          <h2 className="min-w-0 truncate font-semibold">{channel.name}</h2>
          {menu}
          <div className="ml-auto">{search}</div>
        </div>
      ) : (
        <ChatHead
          key="channel"
          title={channel.name}
          icon={
            partner ? (
              <Avatar
                name={channel.name}
                id={partner.id}
                agent={!!channel.agent}
              />
            ) : (
              <Icon
                name={channel.kind === "private" ? "lock" : "hash"}
                className="text-muted size-[1.125rem]"
              />
            )
          }
          back={{
            href: chatPath(workspaceId),
            label: "Zurück zu den Channels",
          }}
          detail={channel.description || memberCountText(channel.memberCount)}
          menu={
            channel.agent ? (
              <>
                <AgentMark />
                {agent && <AgentState running={chat.running} id={agent.id} />}
                {menu}
              </>
            ) : (
              menu
            )
          }
          action={
            <div className="flex items-center gap-2">
              {search}
              {place && (
                <Link
                  href={placeHomePath(workspaceId, place)}
                  className={buttonClass("secondary", "compact")}
                >
                  <Icon
                    name={place.kind === "project" ? "projects" : "knowledge"}
                  />
                  <span className="max-md:sr-only">
                    {place.kind === "project" ? "Zum Projekt" : "Zum Teamspace"}
                  </span>
                </Link>
              )}
            </div>
          }
        />
      )}
      {/* On a phone the bar makes way for it, see globals.css. */}
      <div
        ref={area}
        data-conversation
        className={`${CHAT_CONTENT} relative flex`}
      >
        {conversation && (
          <ConversationView
            chat={chat}
            workspaceId={workspaceId}
            account={account}
            channel={channel}
            conversation={conversation}
            state={state}
            messageId={messageId}
            jumps={jumps}
            unread={channel.unread ?? 0}
            connection={connection}
            problem={problem}
            isCovered={threadId !== null && hasNoRoom}
            takesFocus={takesFocus}
            onThread={thread.open}
          />
        )}
        {threadId && (
          <ThreadView
            key={threadId}
            chat={chat}
            workspaceId={workspaceId}
            account={account}
            channel={channel}
            threadId={threadId}
            root={state.messages.find(({ id }) => id === threadId) ?? null}
            replyId={thread.replyId}
            jumps={jumps}
            // Beside the channel that tells of it already.
            connection={hasNoRoom ? connection : "ok"}
            takesFocus={thread.isChosen}
            onClose={thread.close}
          />
        )}
      </div>
    </>
  );
}

/** Once a thread is closed, its message has the focus, unless something else took it. */
function useFocusBack(
  area: RefObject<HTMLDivElement | null>,
  threadId: string | null,
) {
  const before = useRef<string | null>(null);
  useEffect(() => {
    const closed = threadId === null ? before.current : null;
    before.current = threadId;
    if (closed === null || document.activeElement !== document.body) return;
    const log = area.current?.querySelector<HTMLElement>("[data-chat-log]");
    const row = log?.querySelector(`[data-row="${closed}"]`);
    const target =
      row?.querySelector<HTMLElement>("[data-thread]") ??
      row?.querySelector<HTMLElement>("article") ??
      log;
    target?.focus({ preventScroll: true });
  }, [area, threadId]);
}

/** A channel that was lost while it was open. It looks the same whatever became of it. */
function GoneChannel({
  chat,
  workspaceId,
  channelId,
  onLeave,
  inPlace,
}: {
  chat: WorkspaceChat;
  workspaceId: string;
  channelId: string;
  onLeave?: () => void;
  inPlace: boolean;
}) {
  const [texts, setTexts] = useState<OwnText[]>([]);
  useEffect(() => {
    const offer = (own: OwnText[]) => {
      if (own.length === 0) return;
      setTexts(own);
      // For after a reload, or when the channel comes back.
      chat.draft(channelId).write(own.map(({ text }) => text).join("\n\n"));
    };
    offer(chat.takeTexts(channelId));
  }, [chat, channelId]);
  const way: ReactNode = onLeave ? (
    <Button className="self-start" onClick={onLeave}>
      Zum Chat
    </Button>
  ) : (
    <Link
      href={chatPath(workspaceId)}
      className={`${buttonClass()} self-start`}
    >
      Zum Chat
    </Link>
  );
  return (
    <>
      {!inPlace && (
        <ChatHead
          title={UNAVAILABLE}
          back={{
            href: chatPath(workspaceId),
            label: "Zurück zu den Channels",
          }}
        />
      )}
      <div
        className={`${CHAT_CONTENT} flex flex-col gap-4 overflow-y-auto p-4 md:p-6`}
      >
        <p role="status">
          Diesen Channel gibt es nicht mehr, oder du hast keinen Zugriff mehr
          auf ihn.
        </p>
        <div className="max-w-2xl">
          <OfferedTexts
            texts={texts.map(({ label, text }) => ({
              label,
              text: toShown(text).text,
            }))}
          />
        </div>
        {way}
      </div>
    </>
  );
}
