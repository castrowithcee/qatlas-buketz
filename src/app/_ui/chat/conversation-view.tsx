import {
  useCallback,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  chatMessagePath,
  chatThreadPath,
  filePath,
  SIGN_IN_PATH,
  taskPath,
} from "@/lib/auth/routes";
import { CHAT_REACTIONS_MAX, isConversationKind } from "@/lib/chat/rules";
import { actorLabel } from "@/lib/tasks/actor-label";
import { Button } from "../button";
import { ConfirmSheet } from "../confirm-sheet";
import { copyLink, copyText } from "../copy-link";
import { EmptyState } from "../empty-state";
import { ObjectDrop } from "../files/object-drop";
import type { Connection } from "../follow-changes";
import { Notice } from "../form";
import { Icon } from "../icons";
import { isPlainClick } from "../item-view";
import { OwnTexts } from "../own-text";
import { AgentNotes } from "./agent-notes";
import type { ChatChannel, ChatFile, ChatMessage } from "./api";
import {
  messageCount,
  problemText,
  repliesText,
  replyCount,
  storeProblem,
  taskProblem,
} from "./chat-text";
import { Composer } from "./composer";
import type { Conversation, ConversationState } from "./conversation";
import { EditMessage } from "./edit-message";
import { EmojiPicker } from "./emoji-picker";
import type { StorePlace } from "./file-places-action";
import { FileViewer } from "./file-viewer";
import { isFocusLost } from "./find-popover";
import { createLogView } from "./log-view";
import { isReleased, type FileAction } from "./message-files";
import {
  Divider,
  MessageItem,
  type MessageActions,
  type MessageAction,
} from "./message-item";
import { MessageLog } from "./message-log";
import { dayOf, rowsOf } from "./message-rows";
import { messagePreview, toShown } from "./message-text";
import { ProjectPicker } from "./project-picker";
import { retentionNotice } from "./retention-text";
import { NO_WISHES, withWishes } from "./reactions";
import { createStore } from "./store";
import { StoreFileSheet } from "./store-file-sheet";
import { NO_THREADS } from "./thread-list";
import { useHold } from "./use-hold";
import { isWrittenBy } from "./who";
import type { WorkspaceChat } from "./workspace-chat";

const NOTHING: ConversationState = {
  status: "loading",
  root: null,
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
export const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const RETRY_MS = 5_000;
/** More at once are only counted for a screen reader. */
const MAX_SAID = 3;
const SAID_MS = 5_000;

type Said = {
  tone: "info" | "error";
  text: string;
  /** Leads to what it is about. */
  way?: { href: string; label: string };
};
export type ChatAccount = { id: string; name: string };

/** Opens a channel or thread for as long as this is shown. Null on the server and at first. */
export function useConversation(
  /** Where it is opened. */
  chat: WorkspaceChat,
  channelId: string,
  onOpen: () => Conversation,
) {
  const [opening] = useState(() => createStore<Conversation | null>(null));
  const open = useEffectEvent(onOpen);
  useEffect(() => {
    const opened = open();
    opening.set(opened);
    return () => {
      opened.close();
      opening.set(null);
    };
  }, [chat, channelId, opening]);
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
export function useToday() {
  const [today, setToday] = useState(() => dayOf(new Date()));
  useEffect(() => {
    const timer = setInterval(() => setToday(dayOf(new Date())), 60_000);
    return () => clearInterval(timer);
  }, []);
  return today;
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
          position > from && !isWrittenBy(author, accountId) && body !== null,
      );
      if (fresh.length === 0) return;
      setNews(
        fresh.length > MAX_SAID
          ? messageCount(fresh.length)
          : fresh
              .map(
                (message) =>
                  `${message.author.type === "agent" ? actorLabel(message.author) : (message.author.account?.name ?? "Jemand")}: ${messagePreview(message, window.location.origin)}`,
              )
              .join("\n"),
      );
    };
    check();
    return conversation.subscribe(check);
  }, [conversation, accountId]);
  return news;
}

/** The messages of a channel or, with `threadId`, a thread, and below them the field for another one. */
export function ConversationView({
  chat,
  workspaceId,
  account,
  channel,
  threadId = null,
  conversation,
  state,
  messageId,
  jumps,
  unread,
  connection,
  problem = null,
  isCovered = false,
  takesFocus = false,
  onThread,
}: {
  /** Why something from the menu of the channel did not work. */
  problem?: string | null;
  chat: WorkspaceChat;
  workspaceId: string;
  account: ChatAccount;
  channel: ChatChannel;
  threadId?: string | null;
  conversation: Conversation;
  state: ConversationState;
  /** The one to go to, and with another number of jumps once more. */
  messageId: string | null;
  jumps: number;
  unread: number;
  connection: Connection;
  /** A thread lies over it, so that nothing of it is in sight. */
  isCovered?: boolean;
  /** Whoever opened it is about to write. */
  takesFocus?: boolean;
  /** Opens the thread of a message. A thread has none. */
  onThread?: (threadId: string) => void;
}) {
  const { id: channelId, canWrite, guests, place } = channel;
  /** Where a task from a message goes without a choice. */
  const ownProject = place?.kind === "project" ? place : null;
  const isMaking = useRef(false);
  const { status, root, messages, atEnd, newFrom } = state;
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
  /** A file of a message that something is done with. */
  const [handled, setHandled] = useState<{
    action: FileAction;
    messageId: string;
    file: ChatFile;
  } | null>(null);
  /** The message that something is chosen for, and what the choice stands beside. */
  const [choosing, setChoosing] = useState<{
    what: "emoji" | "project";
    message: ChatMessage;
    beside: Element;
    at: DOMRect;
    origin: Element | null;
  } | null>(null);
  const wishes = useSyncExternalStore(
    chat.wishes.subscribe,
    chat.wishes.snapshot,
    () => NO_WISHES,
  );
  const news = useNews(conversation, account.id);
  const { byId: unreadIn } = useSyncExternalStore(
    chat.threads.subscribe,
    chat.threads.snapshot,
    () => NO_THREADS,
  );
  const router = useRouter();
  const uploads = chat.files(channelId, threadId);
  const area = useRef<HTMLElement>(null);
  useHold(area);

  const outgoing = atEnd ? state.outgoing : NOTHING.outgoing;
  const rows = useMemo(
    () => rowsOf({ root, messages, outgoing, newFrom }, account.id, today),
    [root, messages, outgoing, newFrom, account.id, today],
  );
  const keys = useMemo(() => rows.map(({ key }) => key), [rows]);

  useEffect(() => {
    // What leads somewhere stays until it is closed or something else is said.
    if (said?.tone !== "info" || said.way) return;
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
  }, [conversation, view, isReady, messageId, jumps]);

  useEffect(() => {
    const isWatched = () =>
      !isCovered &&
      document.visibilityState === "visible" &&
      document.hasFocus();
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
  }, [conversation, view, isCovered]);

  const log = () =>
    area.current!.querySelector<HTMLElement>("[data-chat-log]")!;

  const makeTask = useCallback(
    async (message: ChatMessage, project: { id: string; name: string }) => {
      if (isMaking.current) return;
      isMaking.current = true;
      setSaid(null);
      try {
        const { id } = await chat.makeTask(channelId, message.id, project.id);
        setSaid({
          tone: "info",
          text: `Aufgabe in „${project.name}“ angelegt.`,
          way: {
            href: taskPath(workspaceId, project.id, id),
            label: "Aufgabe öffnen",
          },
        });
      } catch (error) {
        setSaid({ tone: "error", text: taskProblem(error) });
      } finally {
        isMaking.current = false;
      }
    },
    [chat, workspaceId, channelId],
  );

  const actions = useMemo<MessageActions>(() => {
    const copy = async (copied: Promise<Said>) => setSaid(await copied);
    const pick: Record<MessageAction, (message: ChatMessage) => void> = {
      reply: ({ id }) => onThread?.(id),
      copy: ({ id, threadId }) =>
        void copy(
          copyLink(
            threadId === null
              ? chatMessagePath(workspaceId, channelId, id)
              : chatThreadPath(workspaceId, channelId, threadId, id),
          ),
        ),
      "copy-text": ({ body }) =>
        void copy(copyText(toShown(body!).text, "Text kopiert.")),
      edit: ({ id }) => setEditing(id),
      delete: setDeleting,
    };
    const choose = (
      what: "emoji" | "project",
      message: ChatMessage,
      beside: Element,
    ) =>
      setChoosing({
        what,
        message,
        beside,
        at: beside.getBoundingClientRect(),
        origin: document.activeElement,
      });
    return {
      async react(message, emoji, reacted) {
        setSaid(null);
        const error = await chat.react(channelId, message.id, emoji, reacted);
        if (!error) return;
        const isFull =
          reacted &&
          message.reactions.length >= CHAT_REACTIONS_MAX &&
          message.reactions.every((one) => one.emoji !== emoji);
        const why =
          error.status !== 409
            ? problemText(error)
            : isFull
              ? `Mehr als ${CHAT_REACTIONS_MAX} verschiedene Emojis nimmt eine Nachricht nicht an.`
              : "Die Nachricht ist gelöscht oder der Channel archiviert.";
        setSaid({ tone: "error", text: `Reaktion nicht gespeichert. ${why}` });
      },
      choose: (message, beside) => choose("emoji", message, beside),
      task(message, beside, made) {
        if (made) router.push(made);
        else if (ownProject) void makeTask(message, ownProject);
        else choose("project", message, beside);
      },
      reactors: ({ id }, emoji) => chat.api.reactors(channelId, id, emoji),
      pick: (action, message) => pick[action](message),
      resend: conversation.resend,
      discard: conversation.discard,
      dropFile: conversation.dropFile,
      file: (action, { id }, file) =>
        setHandled({ action, messageId: id, file }),
    };
  }, [
    chat,
    conversation,
    router,
    workspaceId,
    channelId,
    ownProject,
    makeTask,
    onThread,
  ]);

  async function toEnd() {
    log().focus({ preventScroll: true });
    view.go("end");
    if ((await conversation.toEnd()) === "shown") return;
    view.stay();
    setSaid({
      tone: "error",
      text: `Die neuen ${threadId ? "Antworten" : "Nachrichten"} lassen sich gerade nicht laden.`,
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

  async function storeFile(
    file: ChatFile,
    place: StorePlace,
    folderId: string | null,
  ): Promise<string | null> {
    try {
      const { id } = await chat.api.storeFile(
        channelId,
        file.id,
        place,
        folderId,
      );
      setHandled(null);
      setSaid({
        tone: "info",
        text: `„${file.name}“ in „${place.name}“ abgelegt.`,
        way: { href: filePath(workspaceId, place, id), label: "Datei öffnen" },
      });
      return null;
    } catch (error) {
      return storeProblem(error);
    }
  }
  /** Once a choice is closed, the focus is where it was before, unless something else took it. */
  function endChoosing() {
    setChoosing(null);
    if (!isFocusLost()) return;
    const origin = choosing?.origin;
    if (origin?.isConnected && origin !== document.body) {
      (origin as HTMLElement).focus({ preventScroll: true });
    } else log().focus({ preventScroll: true });
  }
  const besideChoice = () =>
    choosing!.beside.isConnected
      ? choosing!.beside.getBoundingClientRect()
      : choosing!.at;

  const me = useMemo(
    () => ({ id: account.id, name: account.name }),
    [account.id, account.name],
  );
  const shownOf = (message: ChatMessage) => withWishes(message, wishes, me);
  const chosenFor =
    choosing &&
    shownOf(
      [root, ...messages].find((one) => one?.id === choosing.message.id) ??
        choosing.message,
    );
  const holder =
    handled && [root, ...messages].find((one) => one?.id === handled.messageId);
  /** As it is now, null once it is gone with its message. */
  const file = holder
    ? holder.files.find(({ id }) => id === handled!.file.id)
    : handled?.file;
  const newCount = threadId ? replyCount(unread) : messageCount(unread);
  const older = <Older state={state} onLoad={conversation.loadOlder} />;
  const isEmpty = isReady && rows.length === 0 && !state.hasOlder;
  const isConversation = isConversationKind(channel.kind);
  return (
    <section
      ref={area}
      aria-label={
        threadId
          ? "Antworten"
          : `${isConversation ? "Unterhaltung mit" : "Channel"} ${channel.name}`
      }
      // A link in the text of a message that leads to something here, as any other in the app.
      onClick={(event) => {
        const link = (event.target as Element).closest(
          "[data-markdown] a[href]:not([target])",
        );
        if (!link || !isPlainClick(event)) return;
        event.preventDefault();
        router.push(link.getAttribute("href")!);
      }}
      className={`flex min-h-0 min-w-0 flex-1 flex-col ${isCovered ? "invisible" : ""}`}
    >
      {threadId === null && <ShorterRetention chat={chat} />}
      <div className="relative flex min-h-0 flex-1 flex-col">
        {isEmpty ? (
          <div className="mt-auto p-4 md:px-[1.375rem]">
            {channel.lastPosition > 0 && threadId === null ? (
              <EmptyState title="Keine Nachrichten mehr">
                Die früheren sind mit Ablauf der Aufbewahrung gelöscht.
              </EmptyState>
            ) : (
              <EmptyState title="Noch keine Nachrichten">
                {canWrite
                  ? "Schreib die erste."
                  : "Hier hat noch niemand geschrieben."}
              </EmptyState>
            )}
          </div>
        ) : (
          <MessageLog
            view={view}
            rows={keys}
            isComplete={atEnd}
            label={
              threadId
                ? "Antworten im Thread"
                : `Nachrichten ${isConversation ? "mit" : "in"} ${channel.name}`
            }
            // Drawn anew, the lit one would take the focus from whatever has it by then.
            kept={[editing, choosing?.message.id ?? null, lit]}
            isFromTop={threadId !== null}
            top={threadId === null && older}
          >
            {(index) => {
              const { key, ...row } = rows[index]!;
              const { message } = row;
              const isOwn =
                !!message && isWrittenBy(message.author, account.id);
              // What the own agent wrote too.
              const isMine = message?.author.account?.id === account.id;
              const item = (
                <MessageItem
                  {...row}
                  message={message && shownOf(message)}
                  myName={account.name}
                  myId={account.id}
                  isLit={key === lit}
                  canEdit={canWrite && isOwn}
                  canDelete={canWrite && (isMine || channel.canManage)}
                  canReply={canWrite && threadId === null}
                  canReact={canWrite}
                  canMakeTask={canWrite}
                  canStoreFiles={place === null}
                  newReplies={threadId ? null : (unreadIn.get(key) ?? 0)}
                  workspaceId={workspaceId}
                  links={chat.links}
                  running={chat.running}
                  uploads={uploads}
                  actions={actions}
                  editor={
                    message && key === editing ? (
                      <EditMessage
                        workspaceId={workspaceId}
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
              if (key !== threadId) return item;
              return (
                <>
                  {item}
                  <Divider>
                    {repliesText(message?.thread?.replies ?? 0)}
                  </Divider>
                  {older}
                </>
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
            {unread > 0 ? newCount : "Zum Ende"}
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
            {`Die ${threadId ? "Antworten" : "Nachrichten"} lassen sich gerade nicht laden. Es wird weiter versucht.`}
          </Notice>
        )}
        {problem && <Notice tone="error">{problem}</Notice>}
        {said &&
          (said.way ? (
            <div className="flex items-start gap-2">
              <div className="min-w-0 flex-1">
                <Notice tone={said.tone}>
                  {said.text}{" "}
                  <Link href={said.way.href} className="underline">
                    {said.way.label}
                  </Link>
                </Notice>
              </div>
              <Button
                look="quiet"
                icon="close"
                label="Hinweis schließen"
                onClick={() => setSaid(null)}
              />
            </div>
          ) : (
            <Notice tone={said.tone}>{said.text}</Notice>
          ))}
      </div>
      {canWrite && guests && (
        <p className="text-muted mx-3 mb-1.5 flex items-start gap-2 text-sm md:mx-[1.375rem]">
          <Icon name="users" className="mt-0.5 size-4 shrink-0" />
          Hier lesen auch Gäste{" "}
          {place?.kind === "project" ? "des Projekts" : "des Teamspace"} mit.
        </p>
      )}
      {canWrite && threadId === null && channel.agent && (
        <AgentNotes
          workspaceId={workspaceId}
          agent={channel.agent}
          running={chat.running}
        />
      )}
      {canWrite ? (
        <Composer
          workspaceId={workspaceId}
          chat={chat}
          channel={channel}
          threadId={threadId}
          takesFocus={takesFocus}
          onSend={(body, files) => {
            setSaid(null);
            view.go("end");
            conversation.send(body, files);
          }}
        />
      ) : (
        <ClosedChannel chat={chat} channel={channel} threadId={threadId} />
      )}
      {choosing?.what === "emoji" && chosenFor && (
        <EmojiPicker
          chosen={
            new Set(
              chosenFor.reactions
                .filter(({ reacted }) => reacted)
                .map(({ emoji }) => emoji),
            )
          }
          anchor={besideChoice}
          onPick={(emoji) =>
            actions.react(
              chosenFor,
              emoji,
              !chosenFor.reactions.some(
                (one) => one.emoji === emoji && one.reacted,
              ),
            )
          }
          onClose={endChoosing}
        />
      )}
      {choosing?.what === "project" && (
        <ProjectPicker
          chat={chat}
          anchor={besideChoice}
          onPick={(project) => void makeTask(choosing.message, project)}
          onClose={endChoosing}
        />
      )}
      {file && isReleased(file) && handled?.action === "view" && (
        <FileViewer
          file={file}
          onStore={
            place ? null : () => setHandled({ ...handled, action: "store" })
          }
          onClose={() => setHandled(null)}
        />
      )}
      {file && isReleased(file) && handled?.action === "store" && (
        <StoreFileSheet
          workspaceId={workspaceId}
          file={file}
          onStore={(place, folderId) => storeFile(file, place, folderId)}
          onClose={() => setHandled(null)}
        />
      )}
      {deleting && (
        <ConfirmSheet
          title="Nachricht löschen?"
          confirm="Löschen"
          onClose={() => setDeleting(null)}
          onConfirm={() => void remove(deleting)}
        >
          {deleting.files.length > 0 && !place
            ? "Die Nachricht verschwindet mit ihren Dateien für alle und lässt sich nicht zurückholen. Was unter „Dateien“ abgelegt wurde, bleibt."
            : `Der Text verschwindet für alle und lässt sich nicht zurückholen.${deleting.files.length > 0 ? " Die Dateien bleiben unter „Dateien“ im Ordner „Chat“." : ""}`}
        </ConfirmSheet>
      )}
    </section>
  );
}

/** Before messages are kept for a shorter time, whoever reads here learns of it. */
function ShorterRetention({ chat }: { chat: WorkspaceChat }) {
  const retention = useSyncExternalStore(
    chat.retention.subscribe,
    chat.retention.snapshot,
    () => null,
  );
  if (!retention?.next) return null;
  return (
    <p
      role="status"
      className="border-line flex items-start gap-2 border-b px-3 py-2 text-sm md:px-[1.375rem]"
    >
      <Icon name="clock" className="text-notice mt-0.5 size-4 shrink-0" />
      <span>{retentionNotice(retention.next)}</span>
    </p>
  );
}

/** Older messages or replies load by themselves. Only when that failed there is something to do. */
function Older({
  state: { status, root, hasOlder, older },
  onLoad,
}: {
  state: ConversationState;
  onLoad: () => void;
}) {
  if (status !== "ready" || !hasOlder) return null;
  const what = root ? "Ältere Antworten" : "Ältere Nachrichten";
  return (
    <div className="text-muted min-h-target flex items-center justify-center text-sm">
      {older === "failed" ? (
        <Button onClick={onLoad}>{`${what} laden`}</Button>
      ) : (
        `${what} werden geladen`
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
  threadId,
}: {
  chat: WorkspaceChat;
  channel: ChatChannel;
  threadId: string | null;
}) {
  const [draft] = useState(
    () => toShown(chat.draft(channel.id, null, threadId).read()).text,
  );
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
      <ObjectDrop name={channel.name} within="section" />
      {channel.archived ? (
        <p className="text-muted flex items-center gap-2 text-sm">
          <Icon name="archive" />
          {channel.place
            ? `${channel.place.kind === "project" ? "Das Projekt" : "Der Teamspace"} ist archiviert. Hier schreibt niemand mehr.`
            : "Dieser Channel ist archiviert. Hier schreibt niemand mehr."}
        </p>
      ) : channel.person ? (
        <p className="text-muted text-sm">
          {channel.person.deleted
            ? "Dieses Konto gibt es nicht mehr. Du kannst die Unterhaltung weiter lesen."
            : "Du kannst dieser Person gerade nicht schreiben."}
        </p>
      ) : channel.agent ? (
        <p className="text-muted text-sm">
          {channel.agent.deleted
            ? "Diesen Agent gibt es nicht mehr. Du kannst die Unterhaltung weiter lesen."
            : "Du kannst diesem Agent gerade nicht schreiben."}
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
