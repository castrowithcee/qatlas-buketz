"use client";

import Link from "next/link";
import { useEffect, useState, useSyncExternalStore } from "react";
import { chatPath, chatThreadPath } from "@/lib/auth/routes";
import { isConversationKind } from "@/lib/chat/rules";
import { actorLabel } from "../actor";
import { Button } from "../button";
import { EmptyState } from "../empty-state";
import { Notice } from "../form";
import { Icon } from "../icons";
import type { ChatThread } from "./api";
import { ChatHead } from "./channel-view";
import { CHAT_CONTENT } from "./chat-grid";
import { repliesText, replyCount } from "./chat-text";
import { useToday } from "./conversation-view";
import { Faces } from "./message-item";
import { momentOf } from "./message-rows";
import { messagePreview } from "./message-text";
import { createStore } from "./store";
import { NO_THREADS } from "./thread-list";
import { NO_THREAD_PAGES, type ThreadPages } from "./thread-pages";
import { chatOf, type WorkspaceChat } from "./workspace-chat";

const none = () => () => {};

/** All that the account takes part in, for as long as this is shown. */
function useThreadPages(chat: WorkspaceChat) {
  const [opening] = useState(() => createStore<ThreadPages | null>(null));
  useEffect(() => {
    const opened = chat.openThreadPages();
    opening.set(opened);
    return () => {
      opened.close();
      opening.set(null);
    };
  }, [chat, opening]);
  const pages = useSyncExternalStore(
    opening.subscribe,
    opening.snapshot,
    () => null,
  );
  const state = useSyncExternalStore(
    pages?.subscribe ?? none,
    pages?.snapshot ?? (() => NO_THREAD_PAGES),
    () => NO_THREAD_PAGES,
  );
  return { ...state, more: () => pages?.more() };
}

/** The threads that the account takes part in, the one with the latest reply first. */
export function ThreadsView({
  workspaceId,
  accountId,
}: {
  workspaceId: string;
  accountId: string;
}) {
  const chat = chatOf(workspaceId, accountId);
  const { status, threads, hasMore, more } = useThreadPages(chat);
  const { byId } = useSyncExternalStore(
    chat.threads.subscribe,
    chat.threads.snapshot,
    () => NO_THREADS,
  );
  const today = useToday();
  return (
    <>
      <ChatHead
        title="Threads"
        back={{ href: chatPath(workspaceId), label: "Zurück zu den Channels" }}
      />
      <div
        className={`${CHAT_CONTENT} flex flex-col gap-3 overflow-y-auto p-4 md:p-6`}
      >
        {status === "failed" && (
          <Notice>
            Die Threads lassen sich gerade nicht laden. Es wird weiter versucht.
          </Notice>
        )}
        {status === "loading" && (
          <p role="status" className="text-muted text-sm">
            Wird geladen
          </p>
        )}
        {status === "ready" && threads.length === 0 && !hasMore && (
          <EmptyState title="Noch keine Threads">
            Hier steht jeder Thread, in dem du geschrieben hast oder in dem
            jemand auf deine Nachricht geantwortet hat.
          </EmptyState>
        )}
        <ul className="max-w-3xl">
          {threads.map((thread) => (
            <li key={thread.id} className="border-line border-b py-1">
              <ThreadLink
                workspaceId={workspaceId}
                thread={thread}
                unread={byId.get(thread.id) ?? 0}
                today={today}
              />
            </li>
          ))}
        </ul>
        {hasMore && (
          <Button className="self-start" onClick={more}>
            Mehr anzeigen
          </Button>
        )}
      </div>
    </>
  );
}

function ThreadLink({
  workspaceId,
  thread: { id, channel, message },
  unread,
  today,
}: {
  workspaceId: string;
  thread: ChatThread;
  unread: number;
  /** As of dayOf. */
  today: string;
}) {
  const { replies, lastReplyAt, people } = message.thread!;
  return (
    <Link
      href={chatThreadPath(workspaceId, channel.id, id)}
      prefetch={false}
      className="hover:bg-hover rounded-control flex min-w-0 flex-col gap-1 px-2.5 py-2"
    >
      <span className="text-muted flex min-w-0 items-center gap-1.5 text-xs">
        <Icon
          name={
            channel.kind === "private"
              ? "lock"
              : channel.kind === "agent"
                ? "agent"
                : isConversationKind(channel.kind)
                  ? "account"
                  : "hash"
          }
          className="size-3.5 shrink-0"
        />
        <span className="min-w-0 truncate">{channel.name}</span>
        {channel.archived && <span className="shrink-0">· archiviert</span>}
        {unread > 0 && (
          <span className="bg-accent text-accent-fg ml-auto shrink-0 rounded-full px-1.5 text-[0.6875rem] leading-[1.125rem] font-semibold tabular-nums">
            {replyCount(unread)}
          </span>
        )}
      </span>
      <span className={`min-w-0 ${unread > 0 ? "font-semibold" : ""}`}>
        {actorLabel(message.author)}
      </span>
      <span
        className={`line-clamp-2 min-w-0 wrap-anywhere ${message.body === null ? "text-muted text-sm italic" : ""}`}
      >
        {message.body === null
          ? "Nachricht gelöscht"
          : messagePreview(message, window.location.origin)}
      </span>
      <span className="text-muted flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5 text-sm">
        <Faces people={people} />
        <span>{repliesText(replies)}</span>
        <time dateTime={lastReplyAt} className="tabular-nums">
          {`Letzte Antwort: ${momentOf(lastReplyAt, today)}`}
        </time>
      </span>
    </Link>
  );
}
