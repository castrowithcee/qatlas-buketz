"use client";

import {
  useEffect,
  useEffectEvent,
  useId,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
  type RefObject,
} from "react";
import { Button, type ButtonLook } from "./button";
import { controlClass } from "./control-class";
import { Icon, type IconName } from "./icons";
import { findOptions, SEARCH_FROM, type Lookup } from "./option";
import { useMoreAtEnd } from "./people-search";
import { placeBox } from "./place-box";
import { PullHandle, usePullDown } from "./pull-down";
import { PHONE } from "./touch";

export type MenuItem = {
  id: string;
  label: ReactNode;
  /** What a search looks at when the label is not a text. */
  text?: string;
  /** What tells it apart from others, behind the label. */
  detail?: string;
  disabled?: boolean;
  icon?: IconName;
  /** In place of an icon, such as the symbol of a project. Decorative. */
  sign?: ReactNode;
  /** One of several that can be chosen. */
  checked?: boolean;
  /** With `checked`: on or off by itself. */
  toggle?: boolean;
  /** Stands with the others around it in a grid, as the sample that its label is. */
  tile?: boolean;
  /** Leads to other items: the menu stays open. */
  more?: boolean;
  /** The menu stays open, for choosing several. */
  keep?: boolean;
  /** A line before this item. */
  separated?: boolean;
  /** Heading over the items that follow each other with the same one. */
  group?: string;
  /** Destroys something. */
  danger?: boolean;
  /** Says something and cannot be chosen. */
  info?: boolean;
  /** Keys that do the same, in the notation of `aria-keyshortcuts`. */
  shortcut?: string;
};

/** The look of a menu, on a phone a sheet at the bottom, and of what stands in it. */
export const menuBox =
  "border-line bg-surface text-fg rounded-box max-md:backdrop:bg-scrim fixed m-0 max-h-[min(70dvh,28.75rem)] max-w-[min(18.125rem,calc(100vw-1rem))] min-w-[min(13.5rem,calc(100vw-1rem))] border p-[0.3125rem] shadow-lg max-md:inset-x-0 max-md:top-auto max-md:bottom-0 max-md:max-h-[80dvh] max-md:w-full max-md:max-w-none max-md:rounded-t-[1.125rem] max-md:rounded-b-none max-md:border-x-0 max-md:border-b-0 max-md:px-2.5 max-md:pt-2 max-md:pb-[calc(0.875rem+env(safe-area-inset-bottom))] max-md:after:fixed max-md:after:inset-0 max-md:after:-z-1 max-md:after:content-['']";
export const menuItem =
  "hover:bg-hover focus-visible:bg-hover min-h-target flex w-full items-center gap-2.5 rounded-[0.375rem] px-[0.5625rem] py-1 text-left text-sm focus-visible:-outline-offset-2 max-md:min-h-12 max-md:gap-3.5 max-md:px-3 max-md:text-base";
/**
 * An entry of a listbox whose input keeps the focus, the active one marked with `aria-selected`. Where that says what
 * is chosen, the active one gets `activeChoice`. High contrast takes the background away, an outline stands there then.
 */
export const choiceItem = `${menuItem} aria-selected:bg-hover forced-colors:aria-selected:outline-2 cursor-pointer -outline-offset-2 outline-current`;
export const activeChoice = "bg-hover forced-colors:outline-2";
export const menuHeading =
  "text-faint px-[0.5625rem] pt-1.5 pb-1 text-xs max-md:px-3 max-md:pt-2.5 max-md:text-sm";

/** How many tiles stand side by side, see `grid-cols-5`. */
const TILES = 5;

/** The items of a menu, wherever they are shown. The arrows go from one to the next. */
export function MenuItems({
  items,
  onSelect,
}: {
  items: MenuItem[];
  onSelect: (item: MenuItem) => void;
}) {
  const id = useId();
  const runs: MenuItem[][] = [];
  for (const item of items) {
    const run = runs.at(-1);
    if (run && run[0]!.group === item.group && !item.separated) run.push(item);
    else runs.push([item]);
  }
  const buttons = (run: MenuItem[]) => {
    const tiles = run.filter((item) => item.tile);
    if (tiles.length === 0) return run.map(button);
    return [
      ...run.filter((item) => !item.tile).map(button),
      <div
        key={`tiles-${tiles[0]!.id}`}
        role="presentation"
        data-tiles
        className="grid w-fit grid-cols-5 gap-1 p-1.5"
      >
        {tiles.map((item) => (
          <button
            key={item.id}
            type="button"
            role="menuitemradio"
            aria-checked={item.checked ?? false}
            data-tip={item.text}
            disabled={item.disabled}
            onClick={() => onSelect(item)}
            className="rounded-control aria-checked:outline-fg size-[2.375rem] min-h-0 min-w-0 outline-offset-1 focus-visible:outline-offset-3 disabled:opacity-60 aria-checked:outline-2 max-md:size-12 pointer-coarse:size-12"
          >
            {item.label}
          </button>
        ))}
      </div>,
    ];
  };
  const button = (item: MenuItem) =>
    item.info ? (
      <div
        key={item.id}
        role="presentation"
        className="text-muted px-[0.5625rem] py-1 text-xs break-words max-md:px-3 max-md:text-sm"
      >
        {item.label}
      </div>
    ) : (
      <button
        key={item.id}
        type="button"
        role={
          item.checked === undefined
            ? "menuitem"
            : item.toggle
              ? "menuitemcheckbox"
              : "menuitemradio"
        }
        aria-checked={item.checked}
        aria-haspopup={item.more ? "menu" : undefined}
        aria-keyshortcuts={item.shortcut}
        data-keep={item.keep || undefined}
        data-danger={item.danger || undefined}
        disabled={item.disabled}
        onClick={() => onSelect(item)}
        className={`${menuItem} disabled:opacity-60 ${item.danger ? "text-negative" : ""}`}
      >
        {item.sign ??
          (item.icon && (
            <Icon
              name={item.icon}
              className={`size-4 ${item.danger ? "" : "text-muted"}`}
            />
          ))}
        <span className="min-w-0 flex-1 break-words">{item.label}</span>
        {item.detail && (
          <span className="text-muted max-w-1/2 min-w-0 text-right text-xs wrap-anywhere">
            {item.detail}
          </span>
        )}
        {item.checked && <Icon name="check" />}
        {item.more && <Icon name="chevron" className="size-3 -rotate-90" />}
      </button>
    );
  // One flat list, so that an item that stays keeps its element and with it the focus.
  return runs.flatMap((run, at) => {
    const { group, separated, id: first } = run[0]!;
    const heading = `${id}-${at}`;
    const shown =
      group === undefined
        ? buttons(run)
        : [
            <div key={`group-${first}`} role="group" aria-labelledby={heading}>
              <div id={heading} role="presentation" className={menuHeading}>
                {group}
              </div>
              {buttons(run)}
            </div>,
          ];
    return separated && at > 0
      ? [
          <div
            key={`separator-${first}`}
            role="separator"
            className="border-line mx-1 my-1 border-t"
          />,
          ...shown,
        ]
      : shown;
  });
}

const entriesOf = (menu: HTMLElement) => [
  ...menu.querySelectorAll<HTMLButtonElement>("button:not(:disabled)"),
];

/** Goes to the checked item, or to the first. */
export function focusMenu(menu: HTMLElement) {
  const list = entriesOf(menu);
  const checked = list.find((it) => it.getAttribute("aria-checked") === "true");
  (checked ?? list[0])?.focus();
}

/** A menu with a search starts there. */
function focusStart(menu: HTMLElement) {
  const search = menu.querySelector<HTMLInputElement>('input[type="search"]');
  if (search) search.focus();
  else focusMenu(menu);
}

/** What the keys do in a menu, for `onKeyDown` of its element. */
export function onMenuKey(event: KeyboardEvent<HTMLElement>) {
  const list = entriesOf(event.currentTarget);
  const active = document.activeElement as HTMLButtonElement;
  const at = list.indexOf(active);
  const tiles = active.closest("[data-tiles]");
  const inside = tiles ? list.filter((it) => tiles.contains(it)) : [];
  const tile = inside.indexOf(active);
  // From the last row on to what follows the grid, from the first to what is before it.
  const down = Math.min(TILES, inside.length - tile);
  const up = tile < TILES ? tile + 1 : TILES;
  const next = {
    ArrowDown: tiles ? at + down : at + 1,
    ArrowUp: tiles ? at - up : at - 1,
    ArrowRight: tiles ? at + 1 : undefined,
    ArrowLeft: tiles ? at - 1 : undefined,
    Home: 0,
    End: list.length - 1,
  }[event.key];
  if (next === undefined) return;
  event.preventDefault();
  list[(next + list.length) % list.length]?.focus();
}

/** The popover lives in the top layer, so scrolling containers do not clip it. */
export function MenuPopover({
  ref,
  id,
  label,
  items,
  onSelect,
  anchor,
  onClose,
  onToggle,
  searchable = false,
  lookup,
  footer,
  description,
}: {
  ref: RefObject<HTMLDivElement | null>;
  id?: string;
  label: string;
  items: MenuItem[];
  /** The menu is closed by then, unless the item leads to others. */
  onSelect: (item: MenuItem) => void;
  /** What the menu stands beside. */
  anchor: () => { left: number; right?: number; top: number; bottom: number };
  /** Closed with a key or an item. The focus has to go somewhere. */
  onClose: () => void;
  onToggle?: (isOpen: boolean) => void;
  /** From nine choices on, a field above them narrows them down. */
  searchable?: boolean;
  /** The items are found elsewhere, see `peopleItems`. There is always a search then. */
  lookup?: Lookup;
  /** Below the items, such as a field for a typed value. */
  footer?: ReactNode;
  /** Above the items, what the menu is about. With `id` it has `descriptionId(id)`. */
  description?: string;
}) {
  const [isOpen, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const choice = (item: MenuItem) =>
    !item.info && (item.checked !== undefined || item.more === true);
  const search =
    lookup !== undefined ||
    (searchable && items.filter(choice).length >= SEARCH_FROM);
  const found =
    search && !lookup && query.trim()
      ? new Set(
          findOptions(
            items.filter(choice).map((item) => ({
              id: item.id,
              name: item.text ?? String(item.label),
            })),
            query,
          ).map(({ id }) => id),
        )
      : null;
  const visible = found
    ? items.filter((item) => !choice(item) || found.has(item.id))
    : items;
  /** Enter came before the answer that has the first hit. */
  const awaitsFirst = useRef(false);
  function enterQuery(next: string) {
    awaitsFirst.current = false;
    setQuery(next);
    lookup?.search(next);
  }
  function pickFirst() {
    const first = visible.find((item) => choice(item) && !item.disabled);
    if (first) pick(first);
  }
  const isPending = lookup?.isPending ?? false;
  const pickAwaited = useEffectEvent(() => {
    if (!awaitsFirst.current) return;
    awaitsFirst.current = false;
    pickFirst();
  });
  useEffect(() => {
    if (!isPending) pickAwaited();
  }, [isPending]);
  useMoreAtEnd(ref, isOpen ? lookup?.more : undefined);
  // Fields beside the items make it more than a menu.
  const composite = search || Boolean(footer);
  function close() {
    ref.current!.hidePopover();
    onClose();
  }
  // On a phone it is a sheet at the bottom.
  usePullDown(ref, close, PHONE, isOpen);
  function place() {
    const box = ref.current!;
    // As a sheet the styles place it.
    if (window.matchMedia(PHONE).matches) {
      box.style.left = box.style.top = box.style.maxHeight = "";
    } else placeBox(box, anchor());
  }
  useEffect(() => {
    if (!isOpen) return;
    window.addEventListener("resize", place);
    return () => window.removeEventListener("resize", place);
  });
  // Other items of the same menu: the focus was on one that is gone.
  const shown = items.flatMap((item) => (item.info ? [] : item.id)).join();
  const before = useRef(shown);
  useEffect(() => {
    if (before.current === shown) return;
    before.current = shown;
    const menu = ref.current!;
    // An item that stays open for more keeps the focus where it is, and so does a list that others are added to.
    const active = document.activeElement;
    if (
      menu.contains(active) &&
      active !== menu &&
      (lookup || active!.hasAttribute("data-keep"))
    ) {
      place();
      return;
    }
    if (
      menu.contains(document.activeElement) ||
      menu.matches(":popover-open")
    ) {
      place();
      focusStart(menu);
    }
  });
  function pick(item: MenuItem) {
    if (!item.more && !item.keep) close();
    // What leads elsewhere starts the search anew.
    if (item.checked === undefined) enterQuery("");
    onSelect(item);
  }
  const list = <MenuItems items={visible} onSelect={pick} />;
  // A sheet that grew with the answer would move what is just being pressed.
  const steady = "md:w-[18.125rem] max-md:h-[min(80dvh,28.75rem)]";
  return (
    <div
      ref={ref}
      id={id}
      popover="auto"
      role={composite ? "dialog" : "menu"}
      aria-label={label}
      aria-describedby={id && description ? descriptionId(id) : undefined}
      onKeyDown={(event) => {
        if (event.key === "Escape") {
          // A surrounding sheet must stay open.
          event.stopPropagation();
          // The input method takes back what it composes.
          if (event.nativeEvent.isComposing) return;
          event.preventDefault();
          close();
          return;
        }
        if (event.target instanceof HTMLInputElement) {
          // The keys belong to the field; only the search hands on to the items.
          // Enter in the search must not send a form around the menu.
          if (event.target.type === "search" && event.key === "Enter") {
            event.preventDefault();
            if (query.trim() && !event.nativeEvent.isComposing) {
              if (isPending) awaitsFirst.current = true;
              else pickFirst();
            }
          }
          if (event.target.type !== "search" || event.key !== "ArrowDown") {
            return;
          }
        }
        if (event.key === "Tab" && !composite) ref.current!.hidePopover();
        onMenuKey(event);
      }}
      onClick={(event) => {
        // The backdrop of a popover lets taps through to the page, so ::after covers it.
        const menu = ref.current!;
        if (
          event.target === menu &&
          event.clientY < menu.getBoundingClientRect().top
        ) {
          close();
        }
      }}
      onToggle={(event) => {
        const isOpen = event.newState === "open";
        setOpen(isOpen);
        if (!isOpen) enterQuery("");
        if (isOpen) {
          place();
          if (!ref.current!.contains(document.activeElement)) {
            focusStart(ref.current!);
          }
        }
        onToggle?.(isOpen);
      }}
      className={`${menuBox} ${lookup ? steady : ""} max-md:before:text-faint overflow-y-auto max-md:before:block max-md:before:px-3 max-md:before:pt-2.5 max-md:before:pb-1.5 max-md:before:text-sm max-md:before:content-[attr(aria-label)]`}
    >
      <PullHandle className="absolute top-1.5 left-1/2 -translate-x-1/2 md:hidden" />
      {description && (
        <p
          id={id && descriptionId(id)}
          className="text-muted px-[0.5625rem] pt-1.5 pb-2 text-left text-sm font-normal break-words whitespace-pre-wrap max-md:px-3"
        >
          {description}
        </p>
      )}
      {search && (
        <input
          type="search"
          aria-label={`${label} durchsuchen`}
          placeholder="Suchen"
          autoComplete="off"
          value={query}
          className={`${controlClass} mb-1 w-full`}
          onChange={(event) => enterQuery(event.target.value)}
        />
      )}
      {composite ? (
        <div role="menu" aria-label={label}>
          {list}
        </div>
      ) : (
        list
      )}
      {footer && <div className="px-1 pt-2 pb-1">{footer}</div>}
    </div>
  );
}

const descriptionId = (menu: string) => `${menu}-description`;

/** Menu button. With `value` the items are a single choice, otherwise they are actions. */
export function Menu({
  label,
  items,
  onSelect,
  value,
  icon,
  look,
  compact,
  className,
  children,
  onToggle,
  searchable,
  lookup,
  footer,
  description,
  autoFocus = false,
}: {
  label: string;
  items: MenuItem[];
  onSelect: (id: string) => void;
  value?: string;
  icon?: IconName;
  look?: ButtonLook;
  /** A phone shows only the icon of the trigger. */
  compact?: boolean;
  /** Of the trigger. */
  className?: string;
  /** Visible text of the trigger; without it the trigger shows an icon and is named `label`. */
  children?: ReactNode;
  onToggle?: (isOpen: boolean) => void;
  searchable?: boolean;
  /** See MenuPopover. */
  lookup?: Lookup;
  footer?: ReactNode;
  /** See MenuPopover; it describes the trigger as well. */
  description?: string;
  /** The trigger has the focus when the sheet around it opens. */
  autoFocus?: boolean;
}) {
  const id = useId();
  const button = useRef<HTMLButtonElement>(null);
  const popover = useRef<HTMLDivElement>(null);
  const [isOpen, setOpen] = useState(false);
  return (
    <>
      <Button
        ref={button}
        data-autofocus={autoFocus ? "" : undefined}
        look={look}
        compact={compact}
        className={`${look === "primary" ? "" : "aria-expanded:bg-active"} ${className ?? ""}`}
        popoverTarget={id}
        aria-expanded={isOpen}
        aria-haspopup="menu"
        aria-describedby={description ? descriptionId(id) : undefined}
        icon={icon ?? (children ? undefined : "more")}
        label={children ? undefined : label}
      >
        {children}
        {value !== undefined && <Icon name="chevron" className="size-3" />}
      </Button>
      <MenuPopover
        ref={popover}
        id={id}
        label={label}
        items={
          value === undefined
            ? items
            : items.map((item) => ({ ...item, checked: item.id === value }))
        }
        anchor={() => button.current!.getBoundingClientRect()}
        onClose={() => button.current!.focus()}
        onSelect={(item) => onSelect(item.id)}
        onToggle={(open) => {
          setOpen(open);
          onToggle?.(open);
        }}
        searchable={searchable}
        lookup={lookup}
        footer={footer}
        description={description}
      />
    </>
  );
}
