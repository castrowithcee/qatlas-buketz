"use client";

import { memo, useEffect, useMemo, useRef, type ReactNode } from "react";
import { SafeMarkdown } from "@/app/(app)/workspaces/[id]/projekte/[projectId]/aufgaben/markdown";
import { actorLabel, Avatar } from "../actor";
import { Button } from "../button";
import { COPY } from "../copy-link";
import { Icon } from "../icons";
import { Menu, type MenuItem } from "../menu";
import { useUploads } from "../uploads/uploads";
import { AgentState } from "./agent-state";
import type { ChatFile, ChatMessage, ChatParticipant } from "./api";
import { problemText, repliesText } from "./chat-text";
import { LinkCards } from "./link-cards";
import { linkKey, type LinkTargets } from "./link-targets";
import {
  isOnlyLinks,
  namedIn,
  shortIdTitles,
  showNamed,
  useLinkTargets,
} from "./message-links";
import { MessageFiles, type FileAction } from "./message-files";
import type { MessageRow } from "./message-rows";
import type { OutgoingMessage } from "./outbox";
import { PendingFileList } from "./pending-file-list";
import { stateOf, type PendingFile, type PendingFiles } from "./pending-files";
import { ReactionBar } from "./reaction-bar";
import type { RunningAgents } from "./running";
import { timeOf } from "./message-rows";
import { participantName } from "./who";

/** What the menu and the buttons of a message do. */
export type MessageActions = {
  pick: (action: MessageAction, message: ChatMessage) => void;
  resend: (id: string) => void;
  discard: (id: string) => void;
  /** Takes a file out of a message that is on its way. */
  dropFile: (id: string, file: PendingFile) => void;
  file: (action: FileAction, message: ChatMessage, file: ChatFile) => void;
  react: (message: ChatMessage, emoji: string, reacted: boolean) => void;
  /** Opens all emojis beside an element. */
  choose: (message: ChatMessage, beside: Element) => void;
  /** Offers the projects for a task beside an element, or leads to the one that there is. */
  task: (message: ChatMessage, beside: Element, made: string | null) => void;
  /** Everybody who reacted with an emoji. */
  reactors: (message: ChatMessage, emoji: string) => Promise<ChatParticipant[]>;
};
export type MessageAction = "reply" | "copy" | "copy-text" | "edit" | "delete";

/** The line across the messages, with a word in it. */
export function Divider({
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
  isPending = false,
  children,
  ...text
}: {
  isPending?: boolean;
} & Parameters<typeof SafeMarkdown>[0]) {
  return (
    // A new line in the text is one. One that Markdown marks as such comes with a break of its own.
    <div
      className={`min-w-0 leading-[1.375rem] wrap-anywhere pointer-coarse:select-none [&_br]:hidden [&_p]:whitespace-pre-line ${isPending ? "text-muted" : ""}`}
    >
      <SafeMarkdown {...text}>{children}</SafeMarkdown>
    </div>
  );
}

const REPLY = "Im Thread antworten";
const MAKE_TASK = "Aufgabe daraus machen";
const OPEN_TASK = "Zur Aufgabe";
const ALL_EMOJIS = "Alle Emojis";
/** So often used that they are at hand. */
const QUICK = ["👍", "✅"];
const reactLabel = (emoji: string) => `Mit ${emoji} reagieren`;

/** Who took part in the thread of a message and how many replies it has. It opens the thread. */
function ThreadButton({
  thread: { people, replies },
  unread,
  onClick,
}: {
  thread: NonNullable<ChatMessage["thread"]>;
  unread: number;
  onClick: () => void;
}) {
  return (
    <Button
      data-thread
      look="quiet"
      className="text-accent! pointer-coarse:min-h-target! mt-0.5 -ml-2 min-h-7! px-2! py-0! text-sm"
      onClick={onClick}
    >
      <Faces people={people} />
      <span>{repliesText(replies)}</span>
      {unread > 0 && (
        <span className="bg-accent text-accent-fg rounded-full px-1.5 text-xs leading-[1.125rem] tabular-nums">
          {`${unread} neu`}
        </span>
      )}
      <span className="sr-only">
        {`, von ${people.map(participantName).join(", ")}. Thread öffnen`}
      </span>
    </Button>
  );
}

/** Those who take part in a thread, for the eye. */
export const Faces = ({ people }: { people: ChatParticipant[] }) => (
  <span className="flex shrink-0 gap-0.5 [&>*]:size-[1.125rem] [&>*]:text-[0.5rem]">
    {people.map(({ id, name, agent }) => (
      <Avatar key={agent?.id ?? id} id={id} name={name} agent={!!agent} />
    ))}
  </span>
);

/** The files of a message that is on its way. */
function OutgoingFiles({
  outgoing: { id, files },
  scope,
  onDrop,
}: {
  outgoing: OutgoingMessage;
  scope: string;
  onDrop: MessageActions["dropFile"];
}) {
  return (
    <div className="w-full max-w-[34rem] py-0.5">
      <PendingFileList
        label="Dateien"
        scope={scope}
        files={files}
        onRemove={(file, { status }) =>
          status === "uploaded" ? null : () => onDrop(id, file)
        }
      />
    </div>
  );
}

/** Why a message is not there, and what to do about it. */
function NotSent({
  outgoing: { id, error, files },
  scope,
  actions,
}: {
  outgoing: OutgoingMessage;
  scope: string;
  actions: Pick<MessageActions, "resend" | "discard">;
}) {
  const uploads = useUploads(scope);
  const failed = files
    .map((file) => stateOf(file, uploads))
    .filter((state) => state.status === "failed");
  const canResend = failed.every(({ canRetry }) => canRetry);
  return (
    <div className="text-negative flex flex-wrap items-center gap-x-2 text-sm">
      <Icon name="warning" />
      <p role="alert" className="min-w-0 wrap-anywhere">
        {`Nicht gesendet. ${
          canResend
            ? problemText(error)
            : "Entferne die Dateien, die sich nicht hochladen lassen. Danach lässt sie sich erneut senden."
        }`}
      </p>
      <span className="flex flex-wrap">
        {canResend && (
          <Button
            look="quiet"
            className="underline"
            onClick={() => actions.resend(id)}
          >
            Erneut senden
          </Button>
        )}
        <Button
          look="quiet"
          className="underline"
          onClick={() => actions.discard(id)}
        >
          Verwerfen
        </Button>
      </span>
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
  canReply,
  canReact,
  canMakeTask,
  canStoreFiles,
  newReplies,
  workspaceId,
  links,
  running,
  uploads,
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
  /** In a thread, which a reply does not have. */
  canReply: boolean;
  canReact: boolean;
  canMakeTask: boolean;
  /** Not where its files lie in a place already. */
  canStoreFiles: boolean;
  /** How many replies in its thread are new for the account. Null does not show that it has one. */
  newReplies: number | null;
  workspaceId: string;
  /** What messages name, as the account may see it. */
  links: LinkTargets;
  running: RunningAgents;
  /** Of what is still on its way. */
  uploads: Pick<PendingFiles, "scope">;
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
  const hasReacted = (emoji: string) =>
    message!.reactions.some((one) => one.emoji === emoji && one.reacted);
  const mayReact = canReact && message !== null && !isDeleted;
  const body = message ? message.body : outgoing!.body;
  const linked = message?.links;
  const named = useMemo(
    () => linked ?? namedIn(body ?? "", workspaceId),
    [linked, body, workspaceId],
  );
  const targets = useLinkTargets(links, named);
  const made = linked?.find(({ madeHere }) => madeHere);
  const task = made && targets.get(linkKey(made));
  /** Where the task is that was made from the message, when the account sees it. */
  const taskPath = task?.access ? task.href : null;
  const taskLabel = taskPath ? OPEN_TASK : MAKE_TASK;
  const hasTask = !isDeleted && (taskPath !== null || canMakeTask);
  const menu = () => article.current!.querySelector("[data-row-menu]")!;
  const choose = () => actions.choose(message!, menu());
  const toTask = () => actions.task(message!, menu(), taskPath);
  const items: MenuItem[] = [
    ...(canReply
      ? [{ id: "reply", label: REPLY, icon: "comment" } as const]
      : []),
    ...(mayReact
      ? [
          ...QUICK.map((emoji) => ({
            id: emoji,
            label: reactLabel(emoji),
            sign: <span aria-hidden="true">{emoji}</span>,
            checked: hasReacted(emoji),
            toggle: true,
          })),
          { id: "emoji", label: ALL_EMOJIS, icon: "smile" } as const,
        ]
      : []),
    ...(hasTask
      ? [{ id: "task", label: taskLabel, icon: "taskDone" } as const]
      : []),
    COPY,
    ...(body?.trim()
      ? [{ id: "copy-text", label: "Text kopieren", icon: "copy" } as const]
      : []),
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
              agent={message?.author.type === "agent"}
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
            {message?.author.agent && !message.author.agent.deleted && (
              <AgentState running={running} id={message.author.agent.id} />
            )}
            <time dateTime={at} className="text-muted text-xs tabular-nums">
              {time}
            </time>
            {!isFollowing && edited}
          </div>
          {editor ??
            (isDeleted ? (
              <p className="text-muted text-sm italic">Nachricht gelöscht</p>
            ) : (
              <div className="flex max-w-full min-w-0 flex-col items-start gap-1.5 [&>*]:max-w-full">
                {body!.trim() && !isOnlyLinks(body!, workspaceId, named) && (
                  <Text
                    mentions={Object.fromEntries(
                      message?.mentions.map(({ id, name }) => [id, name]) ?? [],
                    )}
                    agents={Object.fromEntries(
                      message?.mentionedAgents.map(({ id, tokenName }) => [
                        id,
                        <span
                          key={id}
                          className="bg-active rounded-control px-1 font-semibold"
                        >
                          @{tokenName} <AgentState running={running} id={id} />
                        </span>,
                      ]) ?? [],
                    )}
                    shortIds={shortIdTitles(named, targets)}
                    prepare={(tree) =>
                      showNamed(tree, workspaceId, named, targets)
                    }
                    isPending={outgoing?.state === "sending"}
                  >
                    {body!}
                  </Text>
                )}
                <LinkCards
                  label="Verlinkt"
                  named={named}
                  targets={targets}
                  first={made}
                />
              </div>
            ))}
          {message && body === "" && message.files.length === 0 && (
            <p className="text-muted text-sm italic">
              Die Datei gibt es hier nicht mehr.
            </p>
          )}
          {message && !isDeleted && (
            <MessageFiles
              files={message.files}
              canStore={canStoreFiles}
              onFile={(action, file) => actions.file(action, message, file)}
            />
          )}
          {outgoing && outgoing.files.length > 0 && (
            <OutgoingFiles
              outgoing={outgoing}
              scope={uploads.scope}
              onDrop={actions.dropFile}
            />
          )}
          {isFollowing && edited}
          {outgoing?.state === "failed" && (
            <NotSent
              outgoing={outgoing}
              scope={uploads.scope}
              actions={actions}
            />
          )}
          {message && message.reactions.length > 0 && (
            <ReactionBar
              reactions={message.reactions}
              canReact={mayReact}
              onReact={(emoji, reacted) =>
                actions.react(message, emoji, reacted)
              }
              loadPeople={(emoji) => actions.reactors(message, emoji)}
            />
          )}
          {message?.thread && newReplies !== null && (
            <ThreadButton
              thread={message.thread}
              unread={newReplies}
              onClick={() => actions.pick("reply", message)}
            />
          )}
        </div>
        {message && !isDeleted && !editor && (
          <div
            data-row-menu
            className="border-line bg-surface rounded-control absolute -top-2 right-1 flex border opacity-0 group-focus-within/message:opacity-100 group-hover/message:opacity-100 has-aria-expanded:opacity-100 pointer-coarse:pointer-events-none pointer-coarse:group-focus-within/message:pointer-events-auto pointer-coarse:has-aria-expanded:pointer-events-auto"
          >
            {mayReact && (
              // A finger has the menu for them.
              <span className="flex pointer-coarse:hidden">
                {QUICK.map((emoji) => (
                  <Button
                    key={emoji}
                    look="quiet"
                    aria-label={reactLabel(emoji)}
                    data-tip={reactLabel(emoji)}
                    aria-pressed={hasReacted(emoji)}
                    className="aria-pressed:bg-accent-soft size-[32px] min-h-0! min-w-0! p-0!"
                    onClick={() =>
                      actions.react(message, emoji, !hasReacted(emoji))
                    }
                  >
                    {emoji}
                  </Button>
                ))}
                <Button
                  look="quiet"
                  icon="smile"
                  label={ALL_EMOJIS}
                  onClick={choose}
                />
              </span>
            )}
            {canReply && (
              // A finger has the menu for it.
              <Button
                look="quiet"
                icon="comment"
                label={REPLY}
                className="pointer-coarse:hidden"
                onClick={() => actions.pick("reply", message)}
              />
            )}
            {hasTask && (
              <Button
                look="quiet"
                icon="taskDone"
                label={taskLabel}
                className="pointer-coarse:hidden"
                onClick={toTask}
              />
            )}
            <Menu
              label={`Nachricht von ${name}, ${time}`}
              look="quiet"
              items={items}
              onSelect={(id) => {
                if (id === "emoji") choose();
                else if (id === "task") toTask();
                else if (QUICK.includes(id)) {
                  actions.react(message, id, !hasReacted(id));
                } else actions.pick(id as MessageAction, message);
              }}
            />
          </div>
        )}
      </article>
    </>
  );
});
