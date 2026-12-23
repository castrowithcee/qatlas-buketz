"use client";

import {
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ComponentProps,
} from "react";
import { flushSync } from "react-dom";
import { controlClass } from "@/app/_ui/choice";
import { mentionMarkdown } from "@/lib/notifications/rules";

type Person = { id: string; name: string };

// An "@" within a word, such as in an e-mail address, opens nothing. Names may hold one space.
const TRIGGER =
  /(?:^|[\s("'„‚>*])@((?:[^\s@()[\]]{1,50}(?: [^\s@()[\]]{0,50})?)?)$/;

type Query = { start: number; text: string };

function queryAt(field: HTMLTextAreaElement): Query | null {
  const caret = field.selectionStart;
  if (field.readOnly || caret !== field.selectionEnd) return null;
  const match = TRIGGER.exec(field.value.slice(0, caret));
  return match && { start: caret - match[1]!.length - 1, text: match[1]! };
}

/** A textarea for Markdown that offers the people to mention after "@". */
export function MentionTextarea({
  label,
  value,
  onText,
  search,
  pinned = false,
  ...textarea
}: {
  label: string;
  value: string;
  onText: (value: string) => void;
  search: (name: string) => Promise<Person[]>;
  /** At the bottom edge: the name only for screen readers, the list above, one line that grows. */
  pinned?: boolean;
} & Omit<ComponentProps<"textarea">, "value" | "onChange">) {
  const id = useId();
  const listId = `${id}-list`;
  const field = useRef<HTMLTextAreaElement>(null);
  const [query, setQuery] = useState<Query | null>(null);
  /** Where the "@" stands whose list was closed with Escape. */
  const [dismissed, setDismissed] = useState<number | null>(null);
  const [found, setFound] = useState<{ text: string; items: Person[] }>();
  const [active, setActive] = useState(0);
  const latest = useRef(search);
  useEffect(() => {
    latest.current = search;
  });

  // Where the browser cannot grow the field by itself.
  useLayoutEffect(() => {
    const element = field.current!;
    if (!pinned || window.CSS?.supports?.("field-sizing", "content")) return;
    element.style.height = "auto";
    // Without a box, such as in a sheet that is not open yet, there is nothing to measure.
    if (!element.scrollHeight) return;
    element.style.height = `${element.scrollHeight + element.offsetHeight - element.clientHeight}px`;
  }, [pinned, value]);

  const wanted = query && query.start !== dismissed ? query.text : null;
  useEffect(() => {
    if (wanted === null) return;
    // Also guards the order: an answer to an earlier text is dropped.
    let stale = false;
    const timer = setTimeout(() => {
      latest.current(wanted).then(
        (items) => {
          if (stale) return;
          setFound({ text: wanted, items });
          setActive(0);
        },
        () => {},
      );
    }, 150);
    return () => {
      stale = true;
      clearTimeout(timer);
    };
  }, [wanted]);

  const answered = wanted !== null && found?.text === wanted;
  const items = answered ? found.items : [];
  const open = items.length > 0;
  const activeId = open ? `${listId}-${active}` : undefined;

  useEffect(() => {
    if (activeId) {
      document.getElementById(activeId)?.scrollIntoView({ block: "nearest" });
    }
  }, [activeId]);

  function follow(element: HTMLTextAreaElement) {
    const next = queryAt(element);
    setQuery((now) =>
      now?.start === next?.start && now?.text === next?.text ? now : next,
    );
    if (next?.start !== dismissed) setDismissed(null);
  }

  function choose(person: Person) {
    const { start, text } = query!;
    const mention = `${mentionMarkdown(person)} `;
    const rest = value.slice(start + 1 + text.length);
    // At once, so that the cursor can be set behind the mention.
    flushSync(() => {
      onText(value.slice(0, start) + mention + rest);
      setQuery(null);
    });
    const caret = start + mention.length;
    field.current!.focus();
    field.current!.setSelectionRange(caret, caret);
  }

  return (
    <div
      className={`flex gap-1 text-sm ${pinned ? "flex-col-reverse" : "flex-col"}`}
    >
      <label htmlFor={id} className={pinned ? "sr-only" : undefined}>
        {label}
      </label>
      <textarea
        {...textarea}
        ref={field}
        id={id}
        className={`${controlClass} ${pinned ? "field-sizing-content max-h-40 resize-none overflow-y-auto py-[0.4375rem]! placeholder:whitespace-nowrap pointer-coarse:py-[0.6875rem]! noscript:resize-y" : ""}`}
        value={value}
        aria-autocomplete="list"
        aria-haspopup="listbox"
        aria-controls={open ? listId : undefined}
        aria-activedescendant={activeId}
        onChange={(event) => {
          onText(event.target.value);
          follow(event.target);
        }}
        onSelect={(event) => follow(event.currentTarget)}
        onBlur={() => setQuery(null)}
        onKeyDown={(event) => {
          const { key, shiftKey, ctrlKey, metaKey, altKey } = event;
          if (!open || event.nativeEvent.isComposing) return;
          if (key === "ArrowDown" || key === "ArrowUp") {
            const step = key === "ArrowDown" ? 1 : items.length - 1;
            setActive((now) => (now + step) % items.length);
          } else if (
            (key === "Enter" || key === "Tab") &&
            !(shiftKey || ctrlKey || metaKey || altKey)
          ) {
            choose(items[active]!);
          } else if (key === "Escape") {
            // Closes the list alone, not the sheet around it.
            event.stopPropagation();
            setDismissed(query!.start);
          } else return;
          event.preventDefault();
        }}
      />
      {open && (
        <ul
          id={listId}
          role="listbox"
          aria-label="Personen erwähnen"
          className="border-control bg-surface rounded-box max-h-60 overflow-y-auto border p-1"
        >
          {items.map((person, index) => (
            <li
              key={person.id}
              id={`${listId}-${index}`}
              role="option"
              aria-selected={index === active}
              // Keeps the focus and with it the keyboard of a phone.
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => choose(person)}
              className="min-h-target rounded-control aria-selected:bg-active aria-selected:border-accent hover:bg-active flex cursor-pointer items-center border-l-4 border-transparent px-2 py-1 wrap-anywhere"
            >
              {person.name}
            </li>
          ))}
        </ul>
      )}
      <p
        role="status"
        className={open ? "sr-only" : "text-muted empty:absolute"}
      >
        {open
          ? `${items.length} ${items.length === 1 ? "Person" : "Personen"} zur Auswahl`
          : answered && !wanted!.includes(" ")
            ? "Niemand gefunden."
            : ""}
      </p>
    </div>
  );
}
