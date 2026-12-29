"use client";

import { useRef, useState, type KeyboardEvent } from "react";
import { SEARCH_CLASS } from "../option";
import { placeByRoom } from "../place-box";
import { PopoverBox, type Anchor } from "../popover-box";
import { PHONE } from "../touch";
import { loadedOnce } from "../use-loaded";

const useList = loadedOnce(() => import("./emoji-list"));

const LABEL = "Reaktion wählen";

/** All emojis with a search, in a `PopoverBox`. */
export function EmojiPicker({
  chosen,
  anchor,
  onPick,
  onClose,
}: {
  chosen: ReadonlySet<string>;
  anchor: () => Anchor;
  /** It is closed by then. */
  onPick: (emoji: string) => void;
  onClose: () => void;
}) {
  const box = useRef<HTMLDivElement>(null);
  const [query, setQuery] = useState("");
  const [columns] = useState(() => (window.matchMedia(PHONE).matches ? 7 : 8));
  const { state, part } = useList();
  const search = () => box.current!.querySelector<HTMLInputElement>("input")!;
  const first = () =>
    box.current!.querySelector<HTMLButtonElement>("button[data-emoji]");

  function pick(emoji: string) {
    onClose();
    onPick(emoji);
  }

  function onKeyDownCapture(event: KeyboardEvent) {
    const { key, shiftKey, target } = event;
    if (event.nativeEvent.isComposing) return;
    const isSearch = target === search();
    // Past either end it closes, and the focus goes on from where it was opened.
    if (key === "Tab" && (shiftKey ? isSearch : !isSearch)) return onClose();
    if (key === "Escape") onClose();
    else if (isSearch && key === "ArrowDown") first()?.focus();
    else if (isSearch && key === "Enter") {
      const found = first();
      if (found && query.trim()) pick(found.dataset.emoji!);
    } else return;
    event.preventDefault();
    // Something around it, such as a thread, would close as well.
    event.stopPropagation();
  }

  return (
    <PopoverBox
      box={box}
      role="dialog"
      label={LABEL}
      state={state}
      isSteady
      anchor={anchor}
      arrange={(element, beside) => {
        const rem = parseFloat(
          getComputedStyle(document.documentElement).fontSize,
        );
        const height = Math.min(28 * rem, 0.7 * window.innerHeight);
        const room = placeByRoom(element, beside, {
          width: 21 * rem,
          height,
        });
        element.style.maxHeight =
          element.style.height = `${Math.min(height, room)}px`;
      }}
      focus={(element) => {
        if (!element.contains(document.activeElement)) {
          search().focus({ preventScroll: true });
        }
      }}
      onKeyDownCapture={onKeyDownCapture}
      onClose={onClose}
      className="overflow-hidden md:w-[21rem] md:max-w-[calc(100vw-1rem)]"
    >
      <input
        type="search"
        aria-label="Emoji suchen"
        placeholder="Suchen"
        autoComplete="off"
        value={query}
        onChange={(event) => setQuery(event.target.value)}
        className={SEARCH_CLASS}
      />
      {part ? (
        <part.EmojiList
          query={query}
          columns={columns}
          chosen={chosen}
          onPick={pick}
          onLeave={() => search().focus()}
        />
      ) : (
        <p
          role={state === "failed" ? "alert" : "status"}
          className="text-muted min-h-target flex items-center px-2 text-sm"
        >
          {state === "failed"
            ? "Die Emojis wurden nicht geladen. Prüfe die Verbindung und öffne sie erneut."
            : "Wird geladen…"}
        </p>
      )}
    </PopoverBox>
  );
}
