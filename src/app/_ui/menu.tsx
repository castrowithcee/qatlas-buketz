"use client";

import { useId, useRef, type KeyboardEvent, type ReactNode } from "react";
import { Button, type ButtonLook } from "./button";
import { Icon, type IconName } from "./icons";

export type MenuItem = { id: string; label: ReactNode; disabled?: boolean };

/**
 * Menu button. With `value` the items are a single choice, otherwise they are actions. The popover
 * lives in the top layer, so scrolling containers do not clip it.
 */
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

  function close() {
    popover.current!.hidePopover();
    button.current!.focus();
  }

  function place() {
    const anchor = button.current!.getBoundingClientRect();
    const box = popover.current!;
    const left = Math.min(anchor.left, innerWidth - box.offsetWidth - 8);
    const below = anchor.bottom + 4;
    const fits = below + box.offsetHeight < innerHeight - 8;
    box.style.left = `${Math.max(8, left)}px`;
    box.style.top = `${fits ? below : Math.max(8, anchor.top - box.offsetHeight - 4)}px`;
  }

  const entries = () => [
    ...popover.current!.querySelectorAll<HTMLButtonElement>(
      "button:not(:disabled)",
    ),
  ];

  function onKeyDown(event: KeyboardEvent) {
    if (event.key === "Escape") {
      // A surrounding sheet must stay open.
      event.preventDefault();
      event.stopPropagation();
      close();
      return;
    }
    if (event.key === "Tab") popover.current!.hidePopover();
    const list = entries();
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
      <div
        ref={popover}
        id={id}
        popover="auto"
        role="menu"
        aria-label={label}
        onKeyDown={onKeyDown}
        onToggle={(event) => {
          if (event.newState !== "open") return;
          place();
          const list = entries();
          (
            list.find((e) => e.getAttribute("aria-checked") === "true") ??
            list[0]
          )?.focus();
        }}
        className="border-control bg-surface text-fg rounded-box fixed m-0 max-h-[70dvh] max-w-[calc(100vw-1rem)] min-w-[min(12rem,calc(100vw-1rem))] overflow-y-auto border p-1 shadow-lg"
      >
        {items.map((item) => (
          <button
            key={item.id}
            type="button"
            role={value === undefined ? "menuitem" : "menuitemradio"}
            aria-checked={value === undefined ? undefined : item.id === value}
            disabled={item.disabled}
            onClick={() => {
              close();
              onSelect(item.id);
            }}
            className="hover:bg-active focus-visible:bg-active min-h-target rounded-control flex w-full items-center gap-2 px-3 text-left text-sm disabled:opacity-60"
          >
            <span className="min-w-0 flex-1 break-words">{item.label}</span>
            {item.id === value && <Icon name="check" />}
          </button>
        ))}
      </div>
    </>
  );
}
