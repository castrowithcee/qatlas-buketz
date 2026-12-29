"use client";

import { memo, useEffect, useRef, type ReactNode } from "react";
import { SafeMarkdown } from "@/app/(app)/workspaces/[id]/projekte/[projectId]/aufgaben/markdown";
import { actorLabel, Avatar } from "../actor";
import { Button } from "../button";
import { COPY } from "../copy-link";
import { Icon } from "../icons";
import { Menu, type MenuItem } from "../menu";
import type { ChatMessage } from "./api";
import { problemText } from "./chat-text";
import type { MessageRow } from "./message-rows";
import { timeOf } from "./message-rows";

export type Names = Record<string, string>;
export type MessageActions = {
  pick: (action: MessageAction, message: ChatMessage) => void;
  resend: (id: string) => void;
  discard: (id: string) => void;
};
export type MessageAction = "copy" | "copy-text" | "edit" | "delete";

/** The line across the messages, with a word in it. */
function Divider({
  isNew = false,
  children,
}: {
  isNew?: boolean;
  children: string;
}) {
  const Word = isNew ? "p" : "h2";
  const line = `h-px flex-1 ${isNew ? "bg-accent" : "bg-rule"}`;
  return (
    <div
      className={`flex items-center gap-3 pt-3.5 pb-1 text-xs ${isNew ? "text-accent font-semibold" : "text-muted"}`}
    >
      <span aria-hidden="true" className={line} />
      <Word>{children}</Word>
      <span aria-hidden="true" className={line} />
    </div>
  );
}

function Text({
  body,
  names,
  isPending = false,
}: {
  body: string;
  names: Names;
  isPending?: boolean;
}) {
  return (
    // A new line in the text is one. One that Markdown marks as such comes with a break of its own.
    <div
      className={`min-w-0 leading-[1.375rem] wrap-anywhere pointer-coarse:select-none [&_br]:hidden [&_p]:whitespace-pre-line ${isPending ? "text-muted" : ""}`}
    >
      <SafeMarkdown mentions={names}>{body}</SafeMarkdown>
    </div>
  );
}

export const MessageItem = memo(function MessageItem({
  message,
  outgoing,
  day,
  isNew,
  isFollowing,
  myName,
  myId,
  isLit,
  canEdit,
  canDelete,
  names,
  actions,
  editor,
}: Omit<MessageRow, "key"> & {
  /** Of the account, for what is still on its way. */
  myName: string;
  myId: string;
  /** Somebody was led to it. */
  isLit: boolean;
  canEdit: boolean;
  canDelete: boolean;
  /** Of the accounts that are mentioned. */
  names: Names;
  actions: MessageActions;
  /** In place of the text, while it is changed. */
  editor?: ReactNode;
}) {
  const article = useRef<HTMLElement>(null);
  useEffect(() => {
    if (isLit) article.current!.focus({ preventScroll: true });
  }, [isLit]);

  const at = message?.createdAt ?? outgoing!.at;
  const name = message ? actorLabel(message.author) : myName;
  const time = timeOf(at);
  const isDeleted = message !== null && message.body === null;
  const edited = message?.editedAt && !isDeleted && (
    <span className="text-muted text-xs">bearbeitet</span>
  );
  const items: MenuItem[] = [
    COPY,
    { id: "copy-text", label: "Text kopieren", icon: "copy" },
    ...(canEdit
      ? [{ id: "edit", label: "Bearbeiten", icon: "edit" } as const]
      : []),
    ...(canDelete
      ? [
          {
            id: "delete",
            label: "Löschen",
            icon: "trash",
            danger: true,
            separated: true,
          } as const,
        ]
      : []),
  ];
  return (
    <>
      {day && <Divider>{day}</Divider>}
      {isNew && <Divider isNew>Neu</Divider>}
      <article
        ref={article}
        // A tap gives it the focus, which shows the button of its menu.
        tabIndex={-1}
        className={`group/message rounded-control relative -mx-2.5 grid grid-cols-[2rem_minmax(0,1fr)] gap-x-[0.6875rem] px-2.5 pb-1 focus-visible:-outline-offset-2 ${isFollowing ? "pt-0.5" : "pt-2"} ${isLit ? "bg-notice-soft" : "hover:bg-raise focus-within:bg-raise"}`}
      >
        {isFollowing ? (
          <span
            aria-hidden="true"
            className="text-muted text-[0.625rem] leading-[1.375rem] tabular-nums opacity-0 group-focus-within/message:opacity-100 group-hover/message:opacity-100"
          >
            {time}
          </span>
        ) : (
          <span className="flex [&>*]:size-8 [&>*]:text-xs">
            <Avatar
              name={message ? (message.author.account?.name ?? "?") : myName}
              id={message ? message.author.account?.id : myId}
            />
          </span>
        )}
        <div className="flex min-w-0 flex-col items-start">
          <div
            className={
              isFollowing
                ? "sr-only"
                : "flex max-w-full flex-wrap items-baseline gap-x-2"
            }
          >
            <span className="min-w-0 font-semibold wrap-anywhere">{name}</span>
            <time dateTime={at} className="text-muted text-xs tabular-nums">
              {time}
            </time>
            {!isFollowing && edited}
          </div>
          {editor ??
            (isDeleted ? (
              <p className="text-muted text-sm italic">Nachricht gelöscht</p>
            ) : (
              <div className="max-w-full min-w-0">
                <Text
                  body={message?.body ?? outgoing!.body}
                  names={names}
                  isPending={outgoing?.state === "sending"}
                />
              </div>
            ))}
          {isFollowing && edited}
          {outgoing?.state === "failed" && (
            <div className="text-negative flex flex-wrap items-center gap-x-2 text-sm">
              <Icon name="warning" />
              <p role="alert" className="min-w-0 wrap-anywhere">
                {`Nicht gesendet. ${problemText(outgoing.error)}`}
              </p>
              <span className="flex flex-wrap">
                <Button
                  look="quiet"
                  className="underline"
                  onClick={() => actions.resend(outgoing.id)}
                >
                  Erneut senden
                </Button>
                <Button
                  look="quiet"
                  className="underline"
                  onClick={() => actions.discard(outgoing.id)}
                >
                  Verwerfen
                </Button>
              </span>
            </div>
          )}
        </div>
        {message && !isDeleted && !editor && (
          <div
            data-row-menu
            className="border-line bg-surface rounded-control absolute -top-2 right-1 flex border opacity-0 group-focus-within/message:opacity-100 group-hover/message:opacity-100 has-aria-expanded:opacity-100 pointer-coarse:pointer-events-none pointer-coarse:group-focus-within/message:pointer-events-auto pointer-coarse:has-aria-expanded:pointer-events-auto"
          >
            <Menu
              label={`Nachricht von ${name}, ${time}`}
              look="quiet"
              items={items}
              onSelect={(id) => actions.pick(id as MessageAction, message)}
            />
          </div>
        )}
      </article>
    </>
  );
});
