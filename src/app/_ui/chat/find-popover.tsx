"use client";

import {
  useEffect,
  useId,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from "react";
import { menuItem } from "../menu";
import { SEARCH_CLASS } from "../option";
import { placeByRoom } from "../place-box";
import { PopoverBox, type Anchor } from "../popover-box";

const TYPING_MS = 150;
const WIDTH = 23;
const HEIGHT = 24;

/** One hit, with what is shown of it. */
export type Found<T> = { id: string; value: T; look: ReactNode };

/**
 * A search in a `PopoverBox` whose hits come from the server for every text, so that nothing has to be
 * loaded as a whole. The focus stays in the field, the arrow keys go through the hits.
 */
export function FindPopover<T>({
  label,
  placeholder,
  none,
  find,
  actions = [],
  anchor,
  onPick,
  onClose,
}: {
  label: string;
  placeholder: string;
  /** What is said when nothing is found, for a text and without one. */
  none: { found: string; yet: string };
  /** Without a text what is offered first. */
  find: (text: string) => Promise<Found<T>[]>;
  /** What else can be done here, above what is offered first. */
  actions?: { id: string; look: ReactNode; act: () => void }[];
  anchor: () => Anchor;
  /** It is closed by then. */
  onPick: (value: T) => void;
  /** It has to be taken away now, and the focus has to go somewhere unless it is elsewhere already. */
  onClose: () => void;
}) {
  const listId = useId();
  const box = useRef<HTMLDivElement>(null);
  const [text, setText] = useState("");
  /** Null: the search failed. */
  const [found, setFound] = useState<{
    text: string;
    hits: Found<T>[] | null;
  }>();
  const [active, setActive] = useState(0);
  const wanted = text.trim();
  const latest = useRef(find);
  useEffect(() => {
    latest.current = find;
  });
  useEffect(() => {
    // An answer to an earlier text is dropped.
    let isStale = false;
    const answer = (hits: Found<T>[] | null) => {
      if (isStale) return;
      setFound({ text: wanted, hits });
      setActive(0);
    };
    const timer = setTimeout(
      () => void latest.current(wanted).then(answer, () => answer(null)),
      wanted ? TYPING_MS : 0,
    );
    return () => {
      isStale = true;
      clearTimeout(timer);
    };
  }, [wanted]);

  const isAnswered = found?.text === wanted;
  // Those for the text before stay until there are others, so that nothing flickers.
  const hits = found?.hits ?? [];
  const offered = wanted ? [] : actions;
  const options = [
    ...offered.map(({ act, ...option }) => ({ ...option, pick: act })),
    ...hits.map(({ value, ...option }) => ({
      ...option,
      pick: () => onPick(value),
    })),
  ];
  const activeId = options[active] ? `${listId}-${active}` : undefined;
  useEffect(() => {
    if (!activeId) return;
    document.getElementById(activeId)?.scrollIntoView({ block: "nearest" });
  }, [activeId]);
  const said = !isAnswered
    ? "Wird gesucht…"
    : found.hits === null
      ? "Das lässt sich gerade nicht laden. Prüfe die Verbindung und versuche es noch einmal."
      : hits.length > 0
        ? `${hits.length} zur Auswahl`
        : wanted
          ? none.found
          : none.yet;

  function pick(option: (typeof options)[number]) {
    onClose();
    option.pick();
  }

  function onKeyDownCapture(event: KeyboardEvent) {
    const { key } = event;
    // While the input method composes, the keys belong to it.
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    if (key === "Tab") return onClose();
    if (key === "Escape") onClose();
    else if (key === "Enter") {
      const option = options[active];
      if (option && (isAnswered || active < offered.length)) pick(option);
    } else if (
      (key === "ArrowDown" || key === "ArrowUp") &&
      options.length > 0
    ) {
      const step = key === "ArrowDown" ? 1 : options.length - 1;
      setActive((active + step) % options.length);
    } else return;
    // A form or thread around it would take them as well.
    event.preventDefault();
    event.stopPropagation();
  }

  return (
    <PopoverBox
      box={box}
      role="dialog"
      label={label}
      state="ready"
      isSteady
      anchor={anchor}
      arrange={(element, beside) => {
        const rem = parseFloat(
          getComputedStyle(document.documentElement).fontSize,
        );
        const height = Math.min(HEIGHT * rem, 0.7 * window.innerHeight);
        const room = placeByRoom(element, beside, {
          width: WIDTH * rem,
          height,
        });
        element.style.maxHeight =
          element.style.height = `${Math.min(height, room)}px`;
      }}
      focus={(element) =>
        element.querySelector("input")!.focus({ preventScroll: true })
      }
      onKeyDownCapture={onKeyDownCapture}
      onClose={onClose}
      className="overflow-hidden md:w-[23rem] md:max-w-[calc(100vw-1rem)]"
    >
      <input
        type="search"
        role="combobox"
        aria-label={placeholder}
        aria-expanded={options.length > 0}
        aria-controls={listId}
        aria-autocomplete="list"
        aria-activedescendant={activeId}
        placeholder={placeholder}
        autoComplete="off"
        enterKeyHint="go"
        value={text}
        onChange={(event) => {
          setText(event.target.value);
          setActive(0);
        }}
        className={SEARCH_CLASS}
      />
      <p
        role="status"
        className={
          hits.length > 0
            ? "sr-only"
            : // Behind the actions, which must not move once it is answered.
              "text-muted min-h-target order-last flex items-center px-[0.5625rem] text-sm"
        }
      >
        {said}
      </p>
      <ul
        id={listId}
        role="listbox"
        aria-label={label}
        className={`min-h-0 overflow-y-auto overscroll-contain ${hits.length > 0 ? "flex-1" : ""}`}
      >
        {options.map((option, index) => (
          <li
            key={option.id}
            id={`${listId}-${index}`}
            role="option"
            aria-selected={index === active}
            // Keeps the focus and with it the keyboard of a phone.
            onMouseDown={(event) => event.preventDefault()}
            onPointerMove={(event) => {
              if (event.pointerType === "mouse") setActive(index);
            }}
            onClick={() => pick(option)}
            className={`${menuItem} aria-selected:bg-hover cursor-pointer ${index > 0 && index === offered.length ? "before:bg-rule relative mt-[0.5625rem] before:absolute before:inset-x-0 before:-top-[0.3125rem] before:h-px" : ""}`}
          >
            {option.look}
          </li>
        ))}
      </ul>
    </PopoverBox>
  );
}

/** Whether the focus went with something that is closed, so that it has to go somewhere. */
export function isFocusLost(): boolean {
  const { activeElement, body } = document;
  return (
    activeElement === body ||
    Boolean(activeElement?.closest('[role="dialog"][popover]'))
  );
}

/** How a hit reads: a sign, a name and, small, what tells it apart. */
export const FoundLook = ({
  sign,
  name,
  detail,
}: {
  sign: ReactNode;
  name: ReactNode;
  detail?: string | null;
}) => (
  <>
    {sign}
    <span className="min-w-0 flex-1 wrap-anywhere">
      {name}
      {detail && (
        <span className="text-muted block text-[0.8125rem]">{detail}</span>
      )}
    </span>
  </>
);
