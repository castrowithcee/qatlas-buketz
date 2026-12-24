"use client";

import type { KeyboardEvent } from "react";

/** Switches between panels of the same place. Each panel has the role tabpanel and the id that `panelId` gives. */
export function Tabs<T extends string>({
  label,
  options,
  value,
  onChange,
  panelId,
  className = "",
}: {
  label: string;
  options: { id: T; label: string }[];
  value: T;
  onChange: (id: T) => void;
  panelId: (id: T) => string;
  className?: string;
}) {
  function move(event: KeyboardEvent<HTMLElement>) {
    const now = options.findIndex(({ id }) => id === value);
    const last = options.length - 1;
    const next = {
      ArrowRight: now === last ? 0 : now + 1,
      ArrowLeft: now === 0 ? last : now - 1,
      Home: 0,
      End: last,
    }[event.key];
    if (next === undefined) return;
    event.preventDefault();
    onChange(options[next]!.id);
    (event.currentTarget.children[next] as HTMLElement).focus();
  }
  return (
    <div
      role="tablist"
      aria-label={label}
      onKeyDown={move}
      className={`bg-active rounded-control flex flex-wrap p-0.5 ${className}`}
    >
      {options.map((option) => (
        <button
          key={option.id}
          type="button"
          role="tab"
          aria-selected={option.id === value}
          aria-controls={panelId(option.id)}
          tabIndex={option.id === value ? 0 : -1}
          onClick={() => onChange(option.id)}
          className="text-muted aria-selected:bg-bg aria-selected:text-fg aria-selected:ring-control min-h-target min-w-fit flex-1 rounded-[0.375rem] px-2 text-[0.8125rem] aria-selected:font-semibold aria-selected:ring-1"
        >
          {option.label}
        </button>
      ))}
    </div>
  );
}
