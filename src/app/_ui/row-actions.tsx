"use client";

import { useRef, type ReactNode } from "react";
import { Menu } from "./menu";

/** Comes into sight with the pointer on its row (`group/row`) or with the focus in it. */
export const onRowHover =
  "md:pointer-fine:opacity-0 md:pointer-fine:group-hover/row:opacity-100 md:pointer-fine:focus-within:opacity-100 md:pointer-fine:has-aria-expanded:opacity-100";

/** Taking off what a row names: a button on hover, on a phone an entry in the menu of the row. */
export function RemoveAction({
  menuLabel,
  itemLabel,
  children,
}: {
  menuLabel: string;
  itemLabel: string;
  /** The form that removes. */
  children: ReactNode;
}) {
  const form = useRef<HTMLSpanElement>(null);
  return (
    <>
      <span
        ref={form}
        className={`max-md:hidden max-md:noscript:inline ${onRowHover}`}
      >
        {children}
      </span>
      <span className="md:hidden noscript:hidden">
        <Menu
          label={menuLabel}
          look="quiet"
          icon="actions"
          items={[{ id: "remove", label: itemLabel, icon: "close" }]}
          onSelect={() => form.current!.querySelector("form")!.requestSubmit()}
        />
      </span>
    </>
  );
}
