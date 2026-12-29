"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import {
  chatMessagePath,
  chatPath,
  placeHomePath,
  SIGN_IN_PATH,
} from "@/lib/auth/routes";
import { MENTION_PREFIX } from "@/lib/notifications/rules";
import { Button, buttonClass } from "../button";
import { ConfirmSheet } from "../confirm-sheet";
import { copyLink, copyText } from "../copy-link";
import { EmptyState } from "../empty-state";
import type { Connection } from "../follow-changes";
import { Notice } from "../form";
import { Icon } from "../icons";
import { OfferedTexts, OwnTexts, UNAVAILABLE, type OwnText } from "../own-text";
import { PageHeader } from "../page-header";
import type { ChatChannel, ChatMessage } from "./api";
import { isMember, NO_CHANNELS } from "./channel-list";
import { ChannelMenu } from "./channel-menu";
import { useShowOpened } from "./chat-frame";
import { memberCountText, messageCount, problemText } from "./chat-text";
import { Composer } from "./composer";
import type { Conversation, ConversationState } from "./conversation";
import { EditMessage } from "./edit-message";
import { createLogView } from "./log-view";
import {
  MessageItem,
  type MessageActions,
  type MessageAction,
  type Names,
} from "./message-item";
import { MessageLog } from "./message-log";
import { dayOf, rowsOf } from "./message-rows";
import { toShown } from "./message-text";
import { createStore } from "./store";
import { useHold } from "./use-hold";
import { chatOf, type WorkspaceChat } from "./workspace-chat";

const NOTHING: ConversationState = {
  status: "loading",
  messages: [],
  outgoing: [],
  hasOlder: false,
  atEnd: false,
  older: "idle",
  newer: "idle",
  lastPosition: 0,
  newFrom: null,
};
const none = () => () => {};
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const RETRY_MS = 5_000;
/** More at once are only counted for a screen reader. */
const MAX_SAID = 3;
const SAID_MS = 5_000;

type Said = { tone: "info" | "error"; text: string };
export type ChatAccount = { id: string; name: string };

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

/** The channel opened for as long as this is shown. Null on the server and at first. */
function useConversation(
  chat: WorkspaceChat,
  channel: ChatChannel,
  messageId: string | null,
) {
  const [opening] = useState(() => createStore<Conversation | null>(null));
  const open = useEffectEvent(() => chat.open(channel, { messageId }));
  useEffect(() => {
    const opened = open();
    opening.set(opened);
    return () => {
      opened.close();
      opening.set(null);
    };
  }, [chat, channel.id, opening]);
  const conversation = useSyncExternalStore(
    opening.subscribe,
    opening.snapshot,
    () => null,
  );
  const state = useSyncExternalStore(
    conversation?.subscribe ?? none,
    conversation?.snapshot ?? (() => NOTHING),
    () => NOTHING,
  );
  return { conversation, state };
}

/** Changes at midnight. */
function useToday() {
  const [today, setToday] = useState(() => dayOf(new Date()));
  useEffect(() => {
    const timer = setInterval(() => setToday(dayOf(new Date())), 60_000);
    return () => clearInterval(timer);
  }, []);
  return today;
}

/** The names of the accounts that are mentioned, as far as they are in the channel. */
function useNames(
  chat: WorkspaceChat,
  channelId: string,
  isNeeded: boolean,
): Names {
  const [names, setNames] = useState<Names>({});
  useEffect(() => {
    if (!isNeeded) return;
    let isLeft = false;
    chat.members(channelId).then(
      (members) => {
        if (isLeft) return;
        setNames(Object.fromEntries(members.map(({ id, name }) => [id, name])));
      },
      // Until the channel is opened again they stay plain text.
      () => {},
    );
    return () => {
      isLeft = true;
    };
  }, [chat, channelId, isNeeded]);
  return names;
}

/** What others write from now on, in words for a screen reader. */
function useNews(conversation: Conversation | null, accountId: string) {
  const [news, setNews] = useState("");
  useEffect(() => {
    if (!conversation) return;
    let known: number | null = null;
    const check = () => {
      const { status, messages, lastPosition } = conversation.snapshot();
      if (status !== "ready") return;
      const from = (known ??= lastPosition);
      if (lastPosition <= from) return;
      known = lastPosition;
      const fresh = messages.filter(
        ({ position, author, body }) =>
          position > from && author.account?.id !== accountId && body !== null,
      );
      if (fresh.length === 0) return;
      setNews(
        fresh.length > MAX_SAID
          ? messageCount(fresh.length)
          : fresh
              .map(
                ({ author, body }) =>
                  `${author.account?.name ?? "Jemand"}: ${toShown(body!).text}`,
              )
              .join("\n"),
      );
    };
    check();
    return conversation.subscribe(check);
  }, [conversation, accountId]);
  return news;
}

/** One channel with its messages. Give it the id of the channel as its key. */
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
  const router = useRouter();
  const [problem, setProblem] = useState<string | null>(null);
  const channel = byId.get(first.id) ?? first;
  const wanted = messageId !== null && UUID.test(messageId) ? messageId : null;
  const { conversation, state } = useConversation(chat, channel, wanted);
  useShowOpened(first.id);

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
  const { place } = channel;
  return (
    <>
      {inPlace ? (
        <div className="border-line col-span-full row-start-1 flex min-h-12 items-center gap-2 border-b px-4 py-1 md:px-6">
          <Icon name="hash" className="text-muted size-[1.125rem] shrink-0" />
          <h2 className="min-w-0 truncate font-semibold">{channel.name}</h2>
          {menu}
        </div>
      ) : (
        <ChatHead
          title={channel.name}
          icon={
            <Icon
              name={channel.kind === "private" ? "lock" : "hash"}
              className="text-muted size-[1.125rem]"
            />
          }
          back={{
            href: chatPath(workspaceId),
            label: "Zurück zu den Channels",
          }}
          detail={channel.description || memberCountText(channel.memberCount)}
          menu={menu}
          action={
            place && (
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
            )
          }
        />
      )}
      {conversation && (
        <OpenChannel
          chat={chat}
          workspaceId={workspaceId}
          account={account}
          channel={channel}
          conversation={conversation}
          state={state}
          messageId={messageId}
          connection={connection}
          problem={problem}
        />
      )}
    </>
  );
}

function OpenChannel({
  chat,
  workspaceId,
  account,
  channel,
  conversation,
  state,
  messageId,
  connection,
  problem,
}: {
  /** Why something from the menu of the channel did not work. */
  problem: string | null;
  chat: WorkspaceChat;
  workspaceId: string;
  account: ChatAccount;
  channel: ChatChannel;
  conversation: Conversation;
  state: ConversationState;
  messageId: string | null;
  connection: Connection;
}) {
  const { id: channelId } = channel;
  const { status, messages, atEnd, newFrom } = state;
  const isReady = status === "ready";
  const today = useToday();
  const [view] = useState(createLogView);
  const { isAtEnd, isFar, lit } = useSyncExternalStore(
    view.subscribe,
    view.snapshot,
    view.snapshot,
  );
  const [editing, setEditing] = useState<string | null>(null);
  const [deleting, setDeleting] = useState<ChatMessage | null>(null);
  const [said, setSaid] = useState<Said | null>(null);
  const news = useNews(conversation, account.id);
  const names = useNames(
    chat,
    channelId,
    messages.some(({ body }) => body?.includes(MENTION_PREFIX)),
  );
  const area = useRef<HTMLElement>(null);
  useHold(area);

  const outgoing = atEnd ? state.outgoing : NOTHING.outgoing;
  const rows = useMemo(
    () => rowsOf({ messages, outgoing, newFrom }, account.id, today),
    [messages, outgoing, newFrom, account.id, today],
  );
  const keys = useMemo(() => rows.map(({ key }) => key), [rows]);

  useEffect(() => {
    if (said?.tone !== "info") return;
    const timer = setTimeout(() => setSaid(null), SAID_MS);
    return () => clearTimeout(timer);
  }, [said]);

  // After the log has taken the rows, and before anything is painted.
  useLayoutEffect(() => {
    if (!isReady) return;
    const { messages, newFrom } = conversation.snapshot();
    if (messageId && messages.some(({ id }) => id === messageId)) {
      return view.go({ key: messageId, at: "center", isLit: true });
    }
    if (!view.hasBegun()) {
      view.go(newFrom ? { key: newFrom, at: "top" } : "end");
    }
    if (!messageId) return;
    let isLeft = false;
    const missing = () => {
      if (isLeft) return;
      view.stay();
      setSaid({
        tone: "error",
        text: "Diese Nachricht gibt es hier nicht.",
      });
    };
    if (!UUID.test(messageId)) return void Promise.resolve().then(missing);
    view.go({ key: messageId, at: "center", isLit: true });
    void conversation.jumpTo(messageId).then((result) => {
      if (result === "gone") return missing();
      if (result === "shown" || isLeft) return;
      view.stay();
      setSaid({
        tone: "error",
        text: "Die Nachricht lässt sich gerade nicht laden. Öffne den Link noch einmal.",
      });
    });
    return () => {
      isLeft = true;
    };
  }, [conversation, view, isReady, messageId]);

  useEffect(() => {
    const isWatched = () =>
      document.visibilityState === "visible" && document.hasFocus();
    let triedAt = 0;
    const mayLoad = (hasMore: boolean, side: ConversationState["older"]) => {
      if (!hasMore) return false;
      // Every scroll asks, so a failure must not lead to the next request at once.
      if (side === "failed" && Date.now() - triedAt < RETRY_MS) return false;
      if (side !== "loading") triedAt = Date.now();
      return side !== "loading";
    };
    const end = view.listen(({ isNearTop, isNearBottom, middle, whole }) => {
      const { messages, outgoing, hasOlder, atEnd, older, newer } =
        conversation.snapshot();
      const positionOf = (key: string | null) =>
        messages.find(({ id }) => id === key)?.position ??
        // Something on its way comes after them all.
        (outgoing.some(({ id }) => id === key)
          ? messages.at(-1)?.position
          : undefined);
      const seen = positionOf(middle);
      if (seen !== undefined) conversation.lookAt(seen);
      const read = positionOf(whole);
      if (read !== undefined && isWatched()) conversation.seen(read);
      if (isNearTop && mayLoad(hasOlder, older)) conversation.loadOlder();
      if (isNearBottom && mayLoad(!atEnd, newer)) conversation.loadNewer();
    });
    view.look();
    window.addEventListener("focus", view.look);
    document.addEventListener("visibilitychange", view.look);
    return () => {
      end();
      window.removeEventListener("focus", view.look);
      document.removeEventListener("visibilitychange", view.look);
    };
  }, [conversation, view]);

  const log = () =>
    area.current!.querySelector<HTMLElement>("[data-chat-log]")!;

  const actions = useMemo<MessageActions>(() => {
    const copy = async (copied: Promise<Said>) => setSaid(await copied);
    const pick: Record<MessageAction, (message: ChatMessage) => void> = {
      copy: ({ id }) =>
        void copy(copyLink(chatMessagePath(workspaceId, channelId, id))),
      "copy-text": ({ body }) =>
        void copy(copyText(toShown(body!).text, "Text kopiert.")),
      edit: ({ id }) => setEditing(id),
      delete: setDeleting,
    };
    return {
      pick: (action, message) => pick[action](message),
      resend: conversation.resend,
      discard: conversation.discard,
    };
  }, [conversation, workspaceId, channelId]);

  async function toEnd() {
    log().focus({ preventScroll: true });
    view.go("end");
    if ((await conversation.toEnd()) === "shown") return;
    view.stay();
    setSaid({
      tone: "error",
      text: "Die neuen Nachrichten lassen sich gerade nicht laden.",
    });
  }

  async function remove(message: ChatMessage) {
    setDeleting(null);
    const result = await conversation.remove(message);
    if (result.status === "done") {
      // Its menu is gone, and with that the focus.
      if (document.activeElement === document.body) {
        log().focus({ preventScroll: true });
      }
      return;
    }
    setSaid({
      tone: "error",
      text:
        result.status === "conflict"
          ? "Die Nachricht wurde inzwischen geändert und deshalb nicht gelöscht. Sieh sie dir noch einmal an."
          : `Nicht gelöscht. ${problemText(result.error)}`,
    });
  }

  const { canWrite, guests, place } = channel;
  const unread = channel.unread ?? 0;
  const isEmpty = isReady && rows.length === 0 && !state.hasOlder;
  return (
    <section
      ref={area}
      aria-label={`Channel ${channel.name}`}
      className={`${CHAT_CONTENT} flex flex-col`}
    >
      <div className="relative flex min-h-0 flex-1 flex-col">
        {isEmpty ? (
          <div className="mt-auto p-4 md:px-[1.375rem]">
            <EmptyState title="Noch keine Nachrichten">
              {canWrite
                ? "Schreib die erste."
                : "Hier hat noch niemand geschrieben."}
            </EmptyState>
          </div>
        ) : (
          <MessageLog
            view={view}
            rows={keys}
            isComplete={atEnd}
            label={`Nachrichten in ${channel.name}`}
            kept={[editing]}
            top={<Older state={state} onLoad={conversation.loadOlder} />}
          >
            {(index) => {
              const { key, ...row } = rows[index]!;
              const { message } = row;
              const isOwn = message?.author.account?.id === account.id;
              return (
                <MessageItem
                  {...row}
                  myName={account.name}
                  myId={account.id}
                  isLit={key === lit}
                  canEdit={canWrite && isOwn}
                  canDelete={canWrite && (isOwn || channel.canManage)}
                  names={names}
                  actions={actions}
                  editor={
                    message && key === editing ? (
                      <EditMessage
                        chat={chat}
                        channelId={channelId}
                        message={message}
                        onChange={conversation.change}
                        onEnd={() => {
                          setEditing(null);
                          log().focus({ preventScroll: true });
                        }}
                      />
                    ) : undefined
                  }
                />
              );
            }}
          </MessageLog>
        )}
        {isReady && !isEmpty && !isAtEnd && (unread > 0 || isFar) && (
          <Button
            look={unread > 0 ? "primary" : "secondary"}
            icon="down"
            className="absolute bottom-3 left-1/2 z-1 -translate-x-1/2 rounded-full! shadow-lg"
            onClick={() => void toEnd()}
          >
            {unread > 0 ? messageCount(unread) : "Zum Ende"}
          </Button>
        )}
      </div>
      <p role="status" className="sr-only">
        {news}
      </p>
      <div className="flex flex-col gap-2 px-3 pb-2 empty:hidden md:px-[1.375rem]">
        <ConnectionLine connection={connection} />
        {status === "failed" && (
          <Notice>
            Die Nachrichten lassen sich gerade nicht laden. Es wird weiter
            versucht.
          </Notice>
        )}
        {problem && <Notice tone="error">{problem}</Notice>}
        {said && <Notice tone={said.tone}>{said.text}</Notice>}
      </div>
      {canWrite && guests && (
        <p className="text-muted mx-3 mb-1.5 flex items-start gap-2 text-sm md:mx-[1.375rem]">
          <Icon name="users" className="mt-0.5 shrink-0" />
          Hier lesen auch Gäste{" "}
          {place?.kind === "project" ? "des Projekts" : "des Teamspace"} mit.
        </p>
      )}
      {canWrite ? (
        <Composer
          chat={chat}
          channel={channel}
          onSend={(body) => {
            view.go("end");
            conversation.send(body);
          }}
        />
      ) : (
        <ClosedChannel chat={chat} channel={channel} />
      )}
      {deleting && (
        <ConfirmSheet
          title="Nachricht löschen?"
          confirm="Löschen"
          onClose={() => setDeleting(null)}
          onConfirm={() => void remove(deleting)}
        >
          Der Text verschwindet für alle und lässt sich nicht zurückholen.
        </ConfirmSheet>
      )}
    </section>
  );
}

/** Older messages load by themselves. Only when that failed there is something to do. */
function Older({
  state: { status, hasOlder, older },
  onLoad,
}: {
  state: ConversationState;
  onLoad: () => void;
}) {
  if (status !== "ready" || !hasOlder) return null;
  return (
    <div className="text-muted min-h-target flex items-center justify-center text-sm">
      {older === "failed" ? (
        <Button onClick={onLoad}>Ältere Nachrichten laden</Button>
      ) : (
        "Ältere Nachrichten werden geladen"
      )}
    </div>
  );
}

function ConnectionLine({ connection }: { connection: Connection }) {
  if (connection === "offline") {
    return (
      <p role="status" className="text-notice flex items-center gap-2 text-sm">
        <Icon name="warning" />
        Keine Verbindung. Neue Nachrichten fehlen, bis sie wieder steht.
      </p>
    );
  }
  if (connection !== "signed_out") return null;
  return (
    <p role="alert" className="text-notice flex items-center gap-2 text-sm">
      <Icon name="warning" />
      <span>
        Du bist abgemeldet.{" "}
        <a href={SIGN_IN_PATH} className="underline">
          Zur Anmeldung
        </a>
      </span>
    </p>
  );
}

/** In place of the field where the account cannot write. What it had begun is not lost. */
function ClosedChannel({
  chat,
  channel,
}: {
  chat: WorkspaceChat;
  channel: ChatChannel;
}) {
  const [draft] = useState(() => toShown(chat.draft(channel.id).read()).text);
  const [isBusy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  async function join() {
    setBusy(true);
    setProblem(null);
    const error = await chat.join(channel.id);
    // Otherwise the field takes this place as soon as the list knows.
    if (!error) return;
    setBusy(false);
    setProblem(problemText(error));
  }
  return (
    <div className="border-line mx-3 mb-3 flex flex-col gap-2 border-t pt-3 md:mx-[1.375rem] md:mb-[1.125rem]">
      {channel.archived ? (
        <p className="text-muted flex items-center gap-2 text-sm">
          <Icon name="archive" />
          {channel.place
            ? `${channel.place.kind === "project" ? "Das Projekt" : "Der Teamspace"} ist archiviert. Hier schreibt niemand mehr.`
            : "Dieser Channel ist archiviert. Hier schreibt niemand mehr."}
        </p>
      ) : channel.place ? (
        <p className="text-muted text-sm">
          Du liest mit. Zum Schreiben brauchst du{" "}
          {channel.place.kind === "project" ? "im Projekt" : "im Teamspace"} das
          Recht zu kommentieren.
        </p>
      ) : (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
          <Button look="primary" disabled={isBusy} onClick={() => void join()}>
            Beitreten
          </Button>
          <p className="text-muted min-w-0 text-sm">
            Du liest mit. Zum Schreiben tritt dem Channel bei.
          </p>
        </div>
      )}
      {problem && <Notice tone="error">{problem}</Notice>}
      {draft && (
        <OwnTexts texts={[{ label: "Noch nicht gesendet", text: draft }]} />
      )}
    </div>
  );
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
