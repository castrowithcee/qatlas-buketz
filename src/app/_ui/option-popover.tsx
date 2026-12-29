"use client";

import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { findOptions, SEARCH_CLASS, SEARCH_FROM, type Option } from "./option";
import { placeByRoom } from "./place-box";
import { PopoverBox, type Anchor } from "./popover-box";
import { loadedOnce } from "./use-loaded";

const useList = loadedOnce(() => import("./option-list"));

/** A list to choose from, in a `PopoverBox`. From nine entries on it has a search with the focus. */
export function OptionPopover({
  id,
  label,
  options,
  chosen,
  multiple = false,
  typed = "",
  anchor,
  onPick,
  onClose,
}: {
  id?: string;
  /** What is chosen. */
  label: string;
  options: readonly Option[];
  /** The ids of the chosen ones. */
  chosen: readonly string[];
  /** Several can be chosen: a pick adds or takes away, and the list stays open. */
  multiple?: boolean;
  /** What the search starts with. */
  typed?: string;
  anchor: () => Anchor;
  /** The list is closed by then, unless several can be chosen. */
  onPick: (id: string) => void;
  /** It has to be taken away now, and the focus has to go somewhere unless it is elsewhere already. */
  onClose: () => void;
}) {
  const box = useRef<HTMLDivElement>(null);
  const [query, setQuery] = useState(typed);
  const { state, part: loaded } = useList();
  const [hasSearch] = useState(options.length >= SEARCH_FROM);
  /** Whether the arrows went to an entry since the last letter. */
  const hasMoved = useRef(false);
  /** Pressed before there was a list. */
  const early = useRef<string[]>([]);
  const shown = hasSearch ? findOptions(options, query) : options;
  const isLong = loaded?.isLong(options);

  function arrange(element: HTMLElement, beside: Anchor) {
    const { style } = element;
    const width = beside.right - beside.left;
    const root = getComputedStyle(document.documentElement);
    const rem = parseFloat(root.fontSize);
    const row = parseFloat(root.getPropertyValue("--target")) * rem;
    const groups = new Set(options.map(({ group }) => group)).size;
    const most = Math.min(28.75 * rem, 0.7 * window.innerHeight);
    const height = Math.min(
      (options.length + 2) * row + groups * 1.75 * rem,
      most,
    );
    style.minWidth = `max(${width}px, min(13.5rem, 100vw - 1rem))`;
    const room = placeByRoom(element, beside, {
      width: Math.max(width, 18.125 * rem),
      height,
    });
    style.maxHeight = `${Math.min(most, room)}px`;
    style.height = hasSearch ? `${height}px` : "";
  }
  useEffect(() => {
    if (state !== "ready") return;
    const keys = early.current;
    early.current = [];
    if (keys.length > 0) void replay(box.current!, keys);
  }, [state]);

  function pick(option: string) {
    // First, so that what follows from the choice finds the focus where it was before.
    if (!multiple) onClose();
    onPick(option);
  }

  /** Before the list gets the key. */
  function onKeyDownCapture(event: KeyboardEvent) {
    const { key } = event;
    if (event.nativeEvent.isComposing) return;
    const take = () => {
      event.preventDefault();
      // Something around it, such as a sheet, would close as well.
      event.stopPropagation();
    };
    if (key === "Escape") {
      take();
      return onClose();
    }
    if (state === "loading" && key !== "Tab") {
      if (hasSearch && !/^(Enter|Arrow(Up|Down))$/.test(key)) return;
      early.current.push(key);
      return take();
    }
    if (/^(Arrow(Up|Down)|Home|End|Page(Up|Down))$/.test(key)) {
      hasMoved.current = true;
    }
    if (key !== "Enter" || !(event.target instanceof HTMLInputElement)) return;
    const isAtOption = event.target.hasAttribute("aria-activedescendant");
    if (isAtOption && (hasMoved.current || !query.trim())) return;
    take();
    const first = shown.find(({ disabled }) => !disabled);
    if (first) pick(first.id);
  }

  return (
    <PopoverBox
      box={box}
      id={id}
      label={label}
      state={state}
      // While searching, it stays as high as it is with all of them.
      isSteady={hasSearch}
      anchor={anchor}
      arrange={arrange}
      focus={(box) =>
        (box.querySelector("input") ?? box).focus({ preventScroll: true })
      }
      onKeyDownCapture={onKeyDownCapture}
      // The focus goes back first, and from there on to the next one.
      onTab={onClose}
      onClose={onClose}
      className={`overflow-hidden ${isLong ? "md:w-[18.125rem]" : ""}`}
    >
      {loaded ? (
        <loaded.OptionList
          label={label}
          options={options}
          shown={shown}
          chosen={chosen}
          multiple={multiple}
          query={hasSearch ? query : null}
          onQuery={(next) => {
            hasMoved.current = false;
            setQuery(next);
          }}
          onPick={pick}
        />
      ) : (
        <>
          {hasSearch && (
            <input
              type="search"
              aria-label={`${label} durchsuchen`}
              placeholder="Suchen"
              autoComplete="off"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              className={SEARCH_CLASS}
            />
          )}
          <p
            role={state === "failed" ? "alert" : "status"}
            className="text-muted min-h-target flex items-center px-[0.5625rem] text-sm"
          >
            {state === "failed"
              ? "Die Liste wurde nicht geladen. Prüfe die Verbindung und öffne sie erneut."
              : "Wird geladen…"}
          </p>
        </>
      )}
    </PopoverBox>
  );
}

/** Each key where the one before has led, as if it were pressed now. */
async function replay(box: HTMLElement, keys: string[]) {
  const frame = () => new Promise(requestAnimationFrame);
  // Until the list has taken the focus from the box.
  for (let n = 0; n < 30 && document.activeElement === box; n++) await frame();
  for (const key of keys) {
    await frame();
    const target = document.activeElement;
    if (!box.contains(target)) return;
    for (const type of ["keydown", "keyup"]) {
      target!.dispatchEvent(
        new window.KeyboardEvent(type, {
          key,
          bubbles: true,
          cancelable: true,
        }),
      );
    }
  }
}
