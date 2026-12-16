"use client";

import { useId, useRef, type KeyboardEvent, type ReactNode } from "react";
import { Icon } from "./icons";

export interface MenuItem {
  id: string;
  label: ReactNode;
  disabled?: boolean;
}

/**
 * Menu button. With `value` the items are a single choice, otherwise they are actions. The popover
 * lives in the top layer, so scrolling containers do not clip it.
 */
export function Menu({
  label,
  value,
  items,
  onSelect,
  className = "border-line bg-surface hover:border-control border px-3",
  children,
}: {
  label: string;
  value?: string;
  items: MenuItem[];
  onSelect: (id: string) => void;
  className?: string;
  children: ReactNode;
}) {
  const id = useId();
  const button = useRef<HTMLButtonElement>(null);
  const popover = useRef<HTMLDivElement>(null);

  function place() {
    const anchor = button.current!.getBoundingClientRect();
    const box = popover.current!;
    const left = Math.min(anchor.left, innerWidth - box.offsetWidth - 8);
    const below = anchor.bottom + 4;
    const fits = below + box.offsetHeight < innerHeight - 8;
    box.style.left = `${Math.max(8, left)}px`;
    box.style.top = `${fits ? below : Math.max(8, anchor.top - box.offsetHeight - 4)}px`;
  }

  function entries(): HTMLButtonElement[] {
    return [
      ...popover.current!.querySelectorAll<HTMLButtonElement>(
        "button:not(:disabled)",
      ),
    ];
  }

  function onKeyDown(event: KeyboardEvent) {
    const list = entries();
    const at = list.indexOf(document.activeElement as HTMLButtonElement);
    const next = {
      ArrowDown: at + 1,
      ArrowUp: at - 1,
      Home: 0,
      End: list.length - 1,
    }[event.key];
    if (event.key === "Tab") popover.current!.hidePopover();
    if (next === undefined) return;
    event.preventDefault();
    list[(next + list.length) % list.length]?.focus();
  }

  return (
    <>
      <button
        ref={button}
        type="button"
        popoverTarget={id}
        aria-haspopup="menu"
        aria-label={label}
        title={label}
        className={`inline-flex items-center justify-center gap-2 rounded-md text-sm ${className}`}
      >
        {children}
        {value !== undefined && <Icon name="chevron" className="size-3" />}
      </button>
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
        className="border-line bg-surface text-fg fixed m-0 max-h-[70dvh] min-w-48 overflow-y-auto rounded-lg border p-1 shadow-lg"
      >
        {items.map((item) => (
          <button
            key={item.id}
            type="button"
            role={value === undefined ? "menuitem" : "menuitemradio"}
            aria-checked={value === undefined ? undefined : item.id === value}
            disabled={item.disabled}
            onClick={() => {
              popover.current!.hidePopover();
              onSelect(item.id);
            }}
            className="hover:bg-active focus-visible:bg-active flex w-full items-center gap-2 rounded-md px-3 text-left text-sm disabled:opacity-50"
          >
            <span className="flex-1">{item.label}</span>
            {item.id === value && <Icon name="check" />}
          </button>
        ))}
      </div>
    </>
  );
}
