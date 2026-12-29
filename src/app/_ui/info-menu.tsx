"use client";

import type { ReactNode } from "react";
import { Menu } from "./menu";

/** A menu that only tells something about the shown object. */
export function InfoMenu({
  label,
  children,
}: {
  label: string;
  children: ReactNode;
}) {
  return (
    <Menu
      label={label}
      look="quiet"
      icon="actions"
      className="min-w-[32px]! shrink-0 px-0! pointer-coarse:min-w-[44px]!"
      items={[{ id: "info", label: children, info: true }]}
      onSelect={() => {}}
    />
  );
}
