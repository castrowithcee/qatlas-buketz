"use client";

import { createContext, useContext, type ReactNode } from "react";
import type { PublicMarks } from "@/lib/shares/public-tree";
import { Icon } from "./icons";

const Context = createContext<PublicMarks>({ teamspaces: [], pages: [] });

/** What is public in the workspaces of the account, read once per request by the frame. */
export function PublicMarksProvider({
  marks,
  children,
}: {
  marks: PublicMarks;
  children: ReactNode;
}) {
  return <Context value={marks}>{children}</Context>;
}

export const usePublicMarks = () => useContext(Context);

/** The globe of what everybody can read. With `onOpen` it leads to the share. */
export function PublicMark({ onOpen }: { onOpen?: () => void }) {
  return onOpen ? (
    <button
      type="button"
      aria-label="Öffentlich lesbar, Freigabe öffnen"
      title="Öffentlich lesbar"
      onClick={onOpen}
      className="rounded-control text-muted hover:bg-hover hover:text-fg inline-flex size-[26px] shrink-0 items-center justify-center pointer-coarse:size-[44px]"
    >
      <Icon name="globe" className="size-4" />
    </button>
  ) : (
    <span title="Öffentlich lesbar" className="text-muted inline-flex shrink-0">
      <Icon name="globe" className="size-3.5" />
      <span className="sr-only">Öffentlich lesbar</span>
    </span>
  );
}
