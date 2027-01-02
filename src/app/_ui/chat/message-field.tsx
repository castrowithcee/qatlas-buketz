import { useContext, useMemo, useRef, useState, type RefObject } from "react";
import { flushSync } from "react-dom";
import { COMMENT_MAX_LENGTH } from "@/lib/tasks/rules";
import { MentionTextarea, type SearchPeople } from "../editor/mention-field";
import { Avatar } from "../actor";
import { Button } from "../button";
import { Icon, type IconName } from "../icons";
import { hitPath } from "../search/hit";
import { PeopleContext } from "../people-search";
import { recentPeople, rememberPerson } from "../picked-people";
import { ShortId } from "../short-id";
import { FindPopover, FoundLook, isFocusLost } from "./find-popover";
import { LinkCards, LinkSign } from "./link-cards";
import {
  titleOf as shownTitle,
  useFieldTitle,
  useLinkTargets,
  useNamedIn,
} from "./message-links";
import { LINK_KINDS } from "./message-text";
import type { useMessageText } from "./use-message-text";
import type { WorkspaceChat } from "./workspace-chat";

/** With a finger there is no other key for a new line. */
export const isTouch = () => window.matchMedia("(pointer: coarse)").matches;

/** As many as the list after "@" shows. */
const MENTIONS = 8;
/** So many places of the list are kept for agents. */
const AGENTS_KEPT = 3;

/** Whom a message can mention, the best match first, the people before the agents. */
function useMentionSearch(chat: WorkspaceChat, channelId: string) {
  const find = useContext(PeopleContext)!.find;
  return useMemo<SearchPeople>(
    () => async (text, recent) => {
      const at = { kind: "chat_channel" as const, id: channelId };
      const [{ items }, agents] = await Promise.all([
        find({ kind: "mentionable", at }, { text, recent }),
        // People can be mentioned all the same.
        chat.api.mentionableAgents(channelId, text).catch(() => []),
      ]);
      const people = items
        .slice(0, MENTIONS - Math.min(agents.length, AGENTS_KEPT))
        .map(({ id, name, groups }) => ({
          ...{ id, name },
          detail: groups.map((group) => group.name).join(", "),
        }));
      const running = chat.running.snapshot();
      return [
        ...people,
        ...agents
          .slice(0, MENTIONS - people.length)
          .map(({ id, name, workspaceAgent }) => ({
            ...{ id, name, agent: true },
            detail: `${workspaceAgent ? "Agent des Workspace" : "Agent"} · ${running.has(id) ? "läuft" : "läuft gerade nicht"}`,
          })),
      ];
    },
    [find, chat, channelId],
  );
}

type SearchedPerson = Awaited<ReturnType<SearchPeople>>[number];
type Written = ReturnType<typeof useMessageText>;

const personLook = ({ id, name, detail, agent }: SearchedPerson) => ({
  id,
  value: { id, name, agent },
  look: (
    <FoundLook
      sign={<Avatar id={id} name={name} agent={agent} />}
      name={name}
      detail={detail}
    />
  ),
});

/** The objects of the workspace that fit to a text, each with its address. */
const findObjects = async (
  chat: WorkspaceChat,
  text: string,
  titleOf: ReturnType<typeof useFieldTitle>,
) =>
  (await chat.api.linkable(text)).flatMap((hit) => {
    const path = hitPath(hit);
    const { id, title, symbol, shortId, place } = hit;
    const kind = hit.kind as keyof typeof LINK_KINDS;
    // The name of a base is that of its place.
    const where = kind === "base" ? "" : ` in ${place?.name}`;
    return path
      ? [
          {
            id,
            value: {
              address: new URL(path, window.location.origin).href,
              title: titleOf({ title, shortId }),
            },
            look: (
              <FoundLook
                sign={<LinkSign kind={kind} id={id} symbol={symbol} />}
                name={
                  <>
                    <ShortId id={shortId} />
                    {shownTitle(title)}
                  </>
                }
                detail={LINK_KINDS[kind] + where}
              />
            ),
          },
        ]
      : [];
  });

export type AttachWay = "file" | "photos" | "camera";
const ATTACH_WAYS: { way: AttachWay; icon: IconName; label: string }[] = [
  { way: "file", icon: "paperclip", label: "Datei anhängen" },
  // Only where there is a camera that takes them.
  { way: "photos", icon: "image", label: "Fotos anhängen" },
  { way: "camera", icon: "camera", label: "Foto aufnehmen" },
];

/** Opens a list and, pressed again, closes it. */
export function FindButton({
  icon,
  label,
  isOpen,
  onOpen,
  onClose,
}: {
  icon: IconName;
  label: string;
  isOpen: boolean;
  onOpen: (button: Element) => void;
  onClose: () => void;
}) {
  // The press alone closes it already, as any beside the list does.
  const wasOpen = useRef(false);
  return (
    <Button
      look="quiet"
      icon={icon}
      label={label}
      aria-haspopup="dialog"
      aria-expanded={isOpen}
      onPointerDown={() => {
        wasOpen.current = isOpen;
      }}
      onClick={(event) => {
        if (wasOpen.current) onClose();
        else onOpen(event.currentTarget);
        wasOpen.current = false;
      }}
    />
  );
}

/**
 * The text of a message, with the ways to link and to mention beside it and above it what it links to.
 * Enter sends it, with Shift it is a new line. It goes into the frame `fieldBox`.
 */
export function MessageField({
  label,
  placeholder,
  written,
  workspaceId,
  chat,
  channelId,
  ref,
  onSend,
  onEscape,
  onAttach,
}: {
  label: string;
  placeholder?: string;
  written: Written;
  workspaceId: string;
  chat: WorkspaceChat;
  channelId: string;
  ref: RefObject<HTMLTextAreaElement | null>;
  onSend: () => void;
  onEscape?: () => void;
  /** Lets files be chosen. Without it none can be attached. */
  onAttach?: (way: AttachWay) => void;
}) {
  const searchPeople = useMentionSearch(chat, channelId);
  const { accountId } = useContext(PeopleContext)!;
  /** What is looked for, and the button that asked for it. */
  const [finding, setFinding] = useState<{
    what: "object" | "person";
    button: Element;
  } | null>(null);
  const titleOf = useFieldTitle();
  const named = useNamedIn(written.linked, workspaceId);
  const targets = useLinkTargets(chat.links, named);

  /** Puts something where the cursor was, apart from what stands around it. */
  function insert(piece: string, address?: string) {
    const { selectionStart, selectionEnd, value } = ref.current!;
    const before = value.slice(0, selectionStart);
    const after = value.slice(selectionEnd);
    const start = `${before}${/(^|[\s(])$/.test(before) ? "" : " "}${piece} `;
    // At once, so that the cursor can be set behind it.
    const end = start.length - 1;
    flushSync(() =>
      written.write(
        start + after.replace(/^ /, ""),
        start.length,
        address === undefined
          ? undefined
          : { start: end - piece.length, end, address },
      ),
    );
    ref.current!.focus();
    ref.current!.setSelectionRange(start.length, start.length);
  }
  const linkLabel = onAttach ? "Anhängen oder verlinken" : "Verlinken";
  const anchor = () => finding!.button.getBoundingClientRect();
  function close() {
    setFinding(null);
    if (isFocusLost()) ref.current!.focus();
  }
  const opens = (what: "object" | "person") => ({
    isOpen: finding?.what === what,
    onOpen: (button: Element) => setFinding({ what, button }),
  });

  return (
    <>
      <FindButton
        icon="plus"
        label={linkLabel}
        {...opens("object")}
        onClose={close}
      />
      {/* The people to mention stand above the text, which is at the lower edge of the window. */}
      <div className="flex min-w-0 flex-1 flex-col-reverse gap-1">
        <MentionTextarea
          ref={ref}
          rows={1}
          aria-label={label}
          placeholder={placeholder}
          maxLength={COMMENT_MAX_LENGTH}
          isGrowing
          value={written.text}
          onText={(text) => written.write(text, ref.current!.selectionEnd)}
          search={async (name, recent) =>
            // Right behind a mention, where the space may be the beginning of a second name.
            written.isChosen(name, ref.current!.selectionEnd)
              ? []
              : // The server finds them, there may be thousands.
                searchPeople(name, recent)
          }
          writeMention={written.mention}
          onKeyDown={(event) => {
            // Safari ends the input method before it tells of the key, by its code alone.
            if (event.nativeEvent.isComposing || event.keyCode === 229) return;
            if (event.key === "Escape" && onEscape) {
              event.preventDefault();
              event.stopPropagation();
              onEscape();
            }
            if (event.key !== "Enter" || event.shiftKey || event.altKey) return;
            if (isTouch()) return;
            event.preventDefault();
            onSend();
          }}
          className="placeholder:text-muted field-sizing-content max-h-[11.25rem] w-full resize-none bg-transparent px-1.5 py-[0.4375rem] leading-[1.3125rem] outline-none"
        />
        <LinkCards
          label="Im Text verlinkt"
          named={named}
          targets={targets}
          isStill
        />
      </div>
      <FindButton
        icon="at"
        label="Jemanden erwähnen"
        {...opens("person")}
        onClose={close}
      />
      {finding?.what === "object" && (
        <FindPopover
          key="object"
          label={linkLabel}
          actions={
            onAttach &&
            ATTACH_WAYS.slice(0, isTouch() ? undefined : 1).map(
              ({ way, icon, label }) => ({
                id: way,
                look: (
                  <FoundLook
                    sign={<Icon name={icon} className="text-muted size-4" />}
                    name={label}
                  />
                ),
                act: () => onAttach(way),
              }),
            )
          }
          placeholder="Aufgabe, Seite, Datei, Base oder Board suchen"
          none={{
            found: "Nichts gefunden.",
            yet: "Hier gibt es noch nichts zum Verlinken.",
          }}
          find={(text) => findObjects(chat, text, titleOf)}
          onPick={({ title, address }) => insert(title, address)}
          anchor={anchor}
          onClose={close}
        />
      )}
      {finding?.what === "person" && (
        <FindPopover
          key="person"
          label="Jemanden erwähnen"
          placeholder="Person oder Agent suchen"
          none={{
            found:
              "Niemand gefunden. Erwähnen lässt sich, wer diesen Channel lesen darf.",
            yet: "Hier gibt es noch niemanden zum Erwähnen.",
          }}
          find={async (text) =>
            (await searchPeople(text, text ? [] : recentPeople(accountId))).map(
              personLook,
            )
          }
          onPick={(person) => {
            if (!person.agent) rememberPerson(accountId, person.id);
            insert(written.mention(person));
          }}
          anchor={anchor}
          onClose={close}
        />
      )}
    </>
  );
}

/** The frame of a field for messages. It shows the focus of the text in it. */
export const fieldBox =
  "border-control bg-bg rounded-box not-in-data-pointer:has-[textarea:focus]:border-accent in-data-pointer:has-[textarea:focus]:border-muted not-in-data-pointer:has-[textarea:focus]:ring-accent flex flex-wrap items-end gap-0.5 border p-[0.3125rem] not-in-data-pointer:has-[textarea:focus]:ring-1";
