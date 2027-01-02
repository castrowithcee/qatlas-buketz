"use client";

import {
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ComponentProps,
  type KeyboardEvent,
  type RefObject,
} from "react";
import { flushSync } from "react-dom";
import { mentionDirective, mentionMarkdown } from "@/lib/notifications/rules";
import { Avatar } from "../actor";
import { choiceItem } from "../menu";
import { OptionLook } from "../option";
import { PeopleContext } from "../people-search";
import { recentPeople, rememberPerson } from "../picked-people";
import type { MentionStyle } from "./mention-menu";
import { useFieldError } from "../field-error";

export type Person = {
  id: string;
  name: string;
  /** What tells them apart from others of the same name, such as their groups. */
  detail?: string;
  /** In the chat an agent can be mentioned as well. */
  agent?: boolean;
};
/** The best first. Without a text those chosen last count, whose ids `recent` has. */
export type SearchPeople = (
  text: string,
  recent: string[],
) => Promise<Person[]>;

/** Whoever types on finds the others. */
const SUGGESTIONS = 8;

// An "@" within a word, such as in an e-mail address, opens nothing. Names may hold one space.
const TRIGGER =
  /(?:^|[\s("'„‚>*\ufffc])@((?:[^\s@()[\]\ufffc]{1,50}(?: [^\s@()[\]\ufffc]{0,50})?)?)$/;

/** Where the "@" stands and what follows it up to the cursor. */
export type MentionQuery = { start: number; text: string };

/** What is searched for in the text in front of the cursor, null without an "@". */
export const mentionSearched = (before: string): string | null =>
  TRIGGER.exec(before)?.[1] ?? null;

/** The list of people to mention, for an input that holds the focus and names the chosen one. */
export function usePeople(
  query: MentionQuery | null,
  search: SearchPeople | undefined,
  choose: (person: Person) => void,
) {
  const listId = `${useId()}-list`;
  const accountId = useContext(PeopleContext)?.accountId;
  /** Where the "@" stands whose list was closed with Escape. */
  const [dismissed, setDismissed] = useState<number | null>(null);
  const [found, setFound] = useState<{ text: string; items: Person[] }>();
  const [active, setActive] = useState(0);
  const latest = useRef(search);
  useEffect(() => {
    latest.current = search;
  });
  if (dismissed !== null && query?.start !== dismissed) setDismissed(null);

  const wanted =
    search && query && query.start !== dismissed ? query.text : null;
  useEffect(() => {
    if (wanted === null) return;
    // Also guards the order: an answer to an earlier text is dropped.
    let stale = false;
    const timer = setTimeout(() => {
      const recent = wanted || !accountId ? [] : recentPeople(accountId);
      latest.current!(wanted, recent).then(
        (items) => {
          if (stale) return;
          setFound({ text: wanted, items: items.slice(0, SUGGESTIONS) });
          setActive(0);
        },
        () => {},
      );
    }, 150);
    return () => {
      stale = true;
      clearTimeout(timer);
    };
  }, [wanted, accountId]);

  function pick(person: Person) {
    if (accountId && !person.agent) rememberPerson(accountId, person.id);
    choose(person);
  }

  const answered = wanted !== null && found?.text === wanted;
  const items = answered ? found.items : [];
  const open = items.length > 0;
  const activeId = open ? `${listId}-${active}` : undefined;

  useEffect(() => {
    const option = activeId && document.getElementById(activeId);
    if (!option) return;
    option.parentElement!.scrollIntoView({ block: "nearest" });
    option.scrollIntoView({ block: "nearest" });
  }, [activeId]);

  const said = open
    ? items.some(({ agent }) => agent)
      ? `${items.length} zur Auswahl`
      : `${items.length} ${items.length === 1 ? "Person" : "Personen"} zur Auswahl`
    : answered && !wanted!.includes(" ")
      ? "Niemand gefunden."
      : "";

  return {
    /** For the input. */
    aria: {
      "aria-autocomplete": "list" as const,
      "aria-haspopup": "listbox" as const,
      "aria-controls": open ? listId : undefined,
      "aria-activedescendant": activeId,
    },
    onKeyDown(event: KeyboardEvent | globalThis.KeyboardEvent) {
      const { key, shiftKey, ctrlKey, metaKey, altKey } = event;
      const { isComposing } =
        "nativeEvent" in event ? event.nativeEvent : event;
      if (!open || isComposing) return;
      if (key === "ArrowDown" || key === "ArrowUp") {
        const step = key === "ArrowDown" ? 1 : items.length - 1;
        setActive((now) => (now + step) % items.length);
        event.stopPropagation();
      } else if (
        (key === "Enter" || key === "Tab") &&
        !(shiftKey || ctrlKey || metaKey || altKey)
      ) {
        event.stopPropagation();
        pick(items[active]!);
      } else if (key === "Escape") {
        // Closes the list alone, not the sheet around it.
        event.stopPropagation();
        setDismissed(query!.start);
      } else return;
      event.preventDefault();
    },
    /** For screen readers, visible when there is nobody to choose. */
    said,
    list: search && (
      <>
        {open && (
          <ul
            id={listId}
            role="listbox"
            aria-label="Personen erwähnen"
            // The margin leaves room for the bar of the editor on a phone.
            className="border-control bg-surface rounded-box max-h-60 overflow-y-auto border p-1 pointer-coarse:scroll-mb-16"
          >
            {items.map((person, index) => (
              <li
                key={person.id}
                id={`${listId}-${index}`}
                role="option"
                aria-selected={index === active}
                // Keeps the focus and with it the keyboard of a phone.
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => pick(person)}
                className={choiceItem}
              >
                <OptionLook
                  option={{
                    ...{ id: person.id, name: person.name },
                    detail: person.detail,
                    sign: (
                      <Avatar
                        name={person.name}
                        id={person.id}
                        agent={person.agent}
                      />
                    ),
                  }}
                />
              </li>
            ))}
          </ul>
        )}
        <p role="status" className={open || !said ? "sr-only" : "text-muted"}>
          {said}
        </p>
      </>
    ),
  };
}

function queryAt(field: HTMLTextAreaElement): MentionQuery | null {
  const caret = field.selectionStart;
  if (field.readOnly || caret !== field.selectionEnd) return null;
  const text = mentionSearched(field.value.slice(0, caret));
  return text === null ? null : { start: caret - text.length - 1, text };
}

/** A textarea for Markdown that, with `search`, offers the people to mention after "@". */
export function MentionTextarea({
  value,
  onText,
  search,
  mentionStyle = "link",
  writeMention,
  isGrowing = false,
  onKeyDown,
  ref,
  ...textarea
}: {
  value: string;
  onText: (value: string) => void;
  search?: SearchPeople;
  mentionStyle?: MentionStyle;
  /** In place of `mentionStyle`, what to write for whoever was chosen. */
  writeMention?: (person: Person) => string;
  /** As high as its text, where the style sheet alone cannot do it. */
  isGrowing?: boolean;
  ref?: RefObject<HTMLTextAreaElement | null>;
} & Omit<ComponentProps<"textarea">, "value" | "onChange" | "ref">) {
  const own = useRef<HTMLTextAreaElement>(null);
  const field = ref ?? own;
  const [query, setQuery] = useState<MentionQuery | null>(null);
  // A growing one stands in a column that is reversed.
  const refused = useFieldError(textarea, isGrowing ? "order-first" : "");
  useLayoutEffect(() => {
    const element = field.current!;
    if (!isGrowing || window.CSS?.supports?.("field-sizing", "content")) return;
    element.style.height = "auto";
    // Without a box, such as in a sheet that is not open yet, there is nothing to measure.
    if (!element.scrollHeight) return;
    element.style.height = `${element.scrollHeight + element.offsetHeight - element.clientHeight}px`;
  }, [field, isGrowing, value]);
  const people = usePeople(query, search, (person) => {
    const { start, text } = query!;
    const write =
      writeMention ??
      (mentionStyle === "link" ? mentionMarkdown : mentionDirective);
    const mention = `${write(person)} `;
    const rest = value.slice(start + 1 + text.length);
    // At once, so that the cursor can be set behind the mention.
    flushSync(() => {
      onText(value.slice(0, start) + mention + rest);
      setQuery(null);
    });
    const caret = start + mention.length;
    field.current!.focus();
    field.current!.setSelectionRange(caret, caret);
  });

  function follow(element: HTMLTextAreaElement) {
    if (!search) return;
    const next = queryAt(element);
    setQuery((now) =>
      now?.start === next?.start && now?.text === next?.text ? now : next,
    );
  }

  return (
    <>
      <textarea
        {...textarea}
        {...(search && people.aria)}
        {...refused.control}
        ref={field}
        value={value}
        onChange={(event) => {
          onText(event.target.value);
          follow(event.target);
        }}
        onSelect={(event) => follow(event.currentTarget)}
        onBlur={() => setQuery(null)}
        onKeyDown={(event) => {
          people.onKeyDown(event);
          if (!event.defaultPrevented) onKeyDown?.(event);
        }}
      />
      {refused.error}
      {people.list}
    </>
  );
}
