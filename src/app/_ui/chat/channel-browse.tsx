"use client";

import Link from "next/link";
import { useCallback, useEffect, useState, useSyncExternalStore } from "react";
import { chatChannelPath, chatPath } from "@/lib/auth/routes";
import { isConversationKind } from "@/lib/chat/rules";
import { Button } from "../button";
import { Segmented } from "../choice";
import { controlClass } from "../control-class";
import { EmptyState } from "../empty-state";
import { Notice } from "../form";
import { Icon } from "../icons";
import { findOptions } from "../option";
import type { ChatChannel } from "./api";
import { isMember, NO_CHANNELS } from "./channel-list";
import { ChatHead } from "./channel-view";
import { CHAT_CONTENT } from "./chat-grid";
import { ChannelTrash } from "./channel-trash";
import { asChatError, channelProblem, memberCountText } from "./chat-text";
import { chatOf, type WorkspaceChat } from "./workspace-chat";

/** Drawn at once, more on request or with the search. */
const STEP = 50;

const byName = new Intl.Collator("de", { numeric: true });

/** The open channels of the workspace, and the archived and deleted ones. Not for guests. */
export function ChannelBrowse({
  workspaceId,
  accountId,
}: {
  workspaceId: string;
  accountId: string;
}) {
  const chat = chatOf(workspaceId, accountId);
  const list = useSyncExternalStore(
    chat.channels.subscribe,
    chat.channels.snapshot,
    () => NO_CHANNELS,
  );
  const [filter, setFilter] = useState<
    "open" | "archived" | "hidden" | "deleted"
  >("open");
  return (
    <>
      <ChatHead
        title="Channels durchsuchen"
        back={{ href: chatPath(workspaceId), label: "Zurück zu den Channels" }}
      />
      <div
        className={`${CHAT_CONTENT} flex flex-col gap-3 overflow-y-auto p-4 md:p-6`}
      >
        {isMember(list) ? (
          <>
            <Segmented
              label="Anzeigen"
              name="filter"
              value={filter}
              options={[
                { id: "open", label: "Offene" },
                { id: "archived", label: "Archivierte" },
                { id: "hidden", label: "Ausgeblendete" },
                { id: "deleted", label: "Gelöschte" },
              ]}
              onChange={setFilter}
            />
            {filter === "deleted" ? (
              <ChannelTrash chat={chat} />
            ) : (
              <Channels
                key={filter}
                chat={chat}
                workspaceId={workspaceId}
                archived={filter === "archived"}
                hidden={filter === "hidden"}
              />
            )}
          </>
        ) : (
          list.status === "ready" && (
            <EmptyState title="Nicht verfügbar">
              Als Gast siehst du nur die Channels, in die dich jemand eingeladen
              hat.
            </EmptyState>
          )
        )}
      </div>
    </>
  );
}

function Channels({
  chat,
  workspaceId,
  archived,
  hidden,
}: {
  chat: WorkspaceChat;
  workspaceId: string;
  archived: boolean;
  hidden: boolean;
}) {
  const [loaded, setLoaded] = useState<{
    channels: ChatChannel[];
    /** Null when all are there. */
    cursor: string | null;
    isStarted: boolean;
  }>({ channels: [], cursor: null, isStarted: false });
  const [query, setQuery] = useState("");
  const [limit, setLimit] = useState(STEP);
  const [problem, setProblem] = useState<string | null>(null);
  const { channels, cursor, isStarted } = loaded;

  // Something changed in a direct conversation as well, but it is no channel to browse.
  const wanted = channels.filter(
    (channel) =>
      !isConversationKind(channel.kind) &&
      (hidden
        ? channel.hidden
        : channel.archived === archived &&
          (archived || channel.kind === "open")),
  );
  const found = findOptions(wanted, query);
  const isSearching = query.trim() !== "";
  // The list has no search of its own, so a search reads all of it.
  const hasMore = !isStarted || cursor !== null;
  const isNeeded = hasMore && (isSearching || found.length < limit);

  /** Puts in what is newer, and takes out what is not there any more. */
  const merge = useCallback(
    (news: ChatChannel[], gone?: string) =>
      setLoaded((before) => {
        const byId = new Map(before.channels.map((one) => [one.id, one]));
        for (const one of news) byId.set(one.id, one);
        if (gone) byId.delete(gone);
        return {
          ...before,
          channels: [...byId.values()].sort((a, b) =>
            byName.compare(a.name, b.name),
          ),
        };
      }),
    [],
  );

  useEffect(() => {
    if (!isNeeded || problem) return;
    let isLeft = false;
    chat.api.page({ archived, hidden, cursor }).then(
      (page) => {
        if (isLeft) return;
        merge(page.data);
        setLoaded((before) => ({
          ...before,
          cursor: page.nextCursor,
          isStarted: true,
        }));
      },
      (error: unknown) => {
        if (!isLeft) setProblem(channelProblem(error));
      },
    );
    return () => {
      isLeft = true;
    };
  }, [chat, archived, hidden, cursor, isNeeded, problem, merge]);

  const read = useCallback(
    (channelId: string) =>
      chat.api.channel(channelId).then(
        (channel) => merge([channel]),
        (error: unknown) => {
          if (asChatError(error).status === 404) merge([], channelId);
        },
      ),
    [chat, merge],
  );
  useEffect(
    () =>
      chat.watchChanges((id) => {
        // Without knowing what changed, everything is read anew.
        if (id) void read(id);
        else setLoaded({ channels: [], cursor: null, isStarted: false });
      }),
    [chat, read],
  );

  async function join(channel: ChatChannel) {
    setProblem(null);
    const error = await chat.join(channel.id);
    if (error) return setProblem(channelProblem(error, "Er ist archiviert."));
    await read(channel.id);
  }

  async function unhide(channel: ChatChannel) {
    setProblem(null);
    try {
      await chat.api.hide(channel.id, false);
    } catch (error) {
      return setProblem(channelProblem(error));
    }
    chat.refresh(channel.id);
    await read(channel.id);
  }

  const shown = found.slice(0, limit);
  return (
    <>
      <input
        type="search"
        aria-label="Alle Channels suchen"
        placeholder="Nach Namen suchen"
        autoComplete="off"
        value={query}
        className={`${controlClass} max-w-xl`}
        onChange={(event) => setQuery(event.target.value)}
      />
      {problem && (
        <div className="flex max-w-xl flex-col items-start gap-2">
          <Notice tone="error">{problem}</Notice>
          <Button onClick={() => setProblem(null)}>Erneut versuchen</Button>
        </div>
      )}
      <p role="status" className="text-muted text-sm">
        {isNeeded && !problem
          ? "Wird geladen"
          : found.length === 0
            ? "Kein Channel gefunden."
            : isSearching
              ? `${found.length} gefunden`
              : ""}
      </p>
      <ul className="max-w-2xl">
        {shown.map((channel) => (
          <li
            key={channel.id}
            className="border-line flex items-center gap-3 border-b py-2"
          >
            <Link
              href={chatChannelPath(workspaceId, channel.id)}
              prefetch={false}
              className="hover:bg-hover rounded-control min-h-target flex min-w-0 flex-1 flex-col justify-center px-2"
            >
              <span className="flex items-center gap-2 text-sm font-semibold break-words">
                <Icon name={channel.kind === "private" ? "lock" : "hash"} />
                {channel.name}
                {channel.kind === "private" && (
                  <span className="sr-only">, privat</span>
                )}
              </span>
              <span className="text-muted line-clamp-2 text-sm break-words">
                {[memberCountText(channel.memberCount), channel.description]
                  .filter(Boolean)
                  .join(" · ")}
              </span>
            </Link>
            {hidden ? (
              <Button
                aria-label={`${channel.name} einblenden`}
                onClick={() => void unhide(channel)}
              >
                Einblenden
              </Button>
            ) : channel.joined ? (
              <span className="text-muted shrink-0 text-sm">Du bist dabei</span>
            ) : (
              !archived && (
                <Button
                  aria-label={`${channel.name} beitreten`}
                  onClick={() => void join(channel)}
                >
                  Beitreten
                </Button>
              )
            )}
          </li>
        ))}
      </ul>
      {!isNeeded && (found.length > limit || hasMore) && (
        <Button
          className="self-start"
          onClick={() => setLimit((now) => now + STEP)}
        >
          Mehr anzeigen
        </Button>
      )}
    </>
  );
}
