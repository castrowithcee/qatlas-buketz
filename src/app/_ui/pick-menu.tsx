"use client";

import { Menu, type MenuItem } from "./menu";

/**
 * A labelled single choice as a menu, which unlike a select can be searched once there are many.
 */
export function PickMenu({
  label,
  items,
  value,
  empty = "Bitte wählen",
  onChange,
}: {
  label: string;
  /** `label` has to be a text. */
  items: (MenuItem & { label: string })[];
  value: string;
  /** What stands there as long as nothing is chosen. */
  empty?: string;
  onChange: (id: string) => void;
}) {
  return (
    <div className="flex min-w-0 flex-col items-start gap-1 text-sm">
      <span aria-hidden="true" className="break-words">
        {label}
      </span>
      <Menu
        label={label}
        look="secondary"
        value={value}
        items={items}
        onSelect={onChange}
        searchable
        className="w-full justify-start! font-normal! [&>svg:last-child]:ml-auto"
      >
        <span className="sr-only">{label}: </span>
        <span className="min-w-0 truncate">
          {items.find(({ id }) => id === value)?.label ?? empty}
        </span>
      </Menu>
    </div>
  );
}
