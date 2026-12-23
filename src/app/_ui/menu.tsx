"use client";

import {
  useEffect,
  useId,
  useRef,
  type KeyboardEvent,
  type ReactNode,
  type RefObject,
} from "react";
import { Button, type ButtonLook } from "./button";
import { Icon, type IconName } from "./icons";
import { placeBox } from "./place-box";

export type MenuItem = {
  id: string;
  label: ReactNode;
  disabled?: boolean;
  icon?: IconName;
  /** One of several that can be chosen. */
  checked?: boolean;
  /** With `checked`: on or off by itself. */
  toggle?: boolean;
  /** Leads to other items: the menu stays open. */
  more?: boolean;
  /** Keys that do the same, in the notation of `aria-keyshortcuts`. */
  shortcut?: string;
};

/** The items of a menu, wherever they are shown. The arrows go from one to the next. */
export function MenuItems({
  items,
  onSelect,
}: {
  items: MenuItem[];
  onSelect: (item: MenuItem) => void;
}) {
  return items.map((item) => (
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
      disabled={item.disabled}
      onClick={() => onSelect(item)}
      className="hover:bg-active focus-visible:bg-active min-h-target rounded-control flex w-full items-center gap-2 px-3 text-left text-sm disabled:opacity-60"
    >
      {item.icon && <Icon name={item.icon} />}
      <span className="min-w-0 flex-1 break-words">{item.label}</span>
      {item.checked && <Icon name="check" />}
      {item.more && <Icon name="chevron" className="size-3 -rotate-90" />}
    </button>
  ));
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

/** What the keys do in a menu, for `onKeyDown` of its element. */
export function onMenuKey(event: KeyboardEvent<HTMLElement>) {
  const list = entriesOf(event.currentTarget);
  const at = list.indexOf(document.activeElement as HTMLButtonElement);
  const next = {
    ArrowDown: at + 1,
    ArrowUp: at - 1,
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
}: {
  ref: RefObject<HTMLDivElement | null>;
  id?: string;
  label: string;
  items: MenuItem[];
  /** The menu is closed by then, unless the item leads to others. */
  onSelect: (item: MenuItem) => void;
  /** What the menu stands beside. */
  anchor: () => { left: number; top: number; bottom: number };
  /** Closed with a key or an item. The focus has to go somewhere. */
  onClose: () => void;
  onToggle?: (isOpen: boolean) => void;
}) {
  function close() {
    ref.current!.hidePopover();
    onClose();
  }
  // Other items of the same menu: the focus was on one that is gone.
  const shown = items.map((item) => item.id).join();
  const before = useRef(shown);
  useEffect(() => {
    if (before.current === shown) return;
    before.current = shown;
    const menu = ref.current!;
    if (
      menu.contains(document.activeElement) ||
      menu.matches(":popover-open")
    ) {
      placeBox(menu, anchor());
      focusMenu(menu);
    }
  });
  return (
    <div
      ref={ref}
      id={id}
      popover="auto"
      role="menu"
      aria-label={label}
      onKeyDown={(event) => {
        if (event.key === "Escape") {
          // A surrounding sheet must stay open.
          event.preventDefault();
          event.stopPropagation();
          close();
          return;
        }
        if (event.key === "Tab") ref.current!.hidePopover();
        onMenuKey(event);
      }}
      onToggle={(event) => {
        const isOpen = event.newState === "open";
        if (isOpen) {
          placeBox(ref.current!, anchor());
          if (!ref.current!.contains(document.activeElement)) {
            focusMenu(ref.current!);
          }
        }
        onToggle?.(isOpen);
      }}
      className="border-control bg-surface text-fg rounded-box fixed m-0 max-h-[70dvh] max-w-[calc(100vw-1rem)] min-w-[min(12rem,calc(100vw-1rem))] overflow-y-auto border p-1 shadow-lg"
    >
      <MenuItems
        items={items}
        onSelect={(item) => {
          if (!item.more) close();
          onSelect(item);
        }}
      />
    </div>
  );
}

/** Menu button. With `value` the items are a single choice, otherwise they are actions. */
export function Menu({
  label,
  items,
  onSelect,
  value,
  icon,
  look,
  className,
  children,
}: {
  label: string;
  items: MenuItem[];
  onSelect: (id: string) => void;
  value?: string;
  icon?: IconName;
  look?: ButtonLook;
  /** Of the trigger. */
  className?: string;
  /** Visible text of the trigger; without it the trigger shows an icon and is named `label`. */
  children?: ReactNode;
}) {
  const id = useId();
  const button = useRef<HTMLButtonElement>(null);
  const popover = useRef<HTMLDivElement>(null);
  return (
    <>
      <Button
        ref={button}
        look={look}
        className={className}
        popoverTarget={id}
        aria-haspopup="menu"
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
      />
    </>
  );
}
