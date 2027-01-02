"use client";

import { useTranslations } from "next-intl";
import { createContext, useContext, type ReactNode } from "react";
import { publicThrough, type PublicMarks } from "@/lib/shares/public-tree";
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
  const t = useTranslations("frame.publicMark");
  return onOpen ? (
    <button
      type="button"
      aria-label={t("open")}
      data-tip={t("label")}
      onClick={onOpen}
      className="rounded-control text-muted hover:bg-hover hover:text-fg inline-flex size-[26px] shrink-0 items-center justify-center pointer-coarse:size-[44px]"
    >
      <Icon name="globe" className="size-4" />
    </button>
  ) : (
    <span data-tip={t("label")} className="text-muted inline-flex shrink-0">
      <Icon name="globe" className="size-3.5" />
      <span className="sr-only">{t("label")}</span>
    </span>
  );
}

/** Before something is added at a public place: everybody will be able to read it. */
export function NewPublicNote({
  placeId,
  ancestorIds,
  children,
}: {
  placeId: string;
  /** The page it goes below and those above it, the top one first; none at the top. */
  ancestorIds: string[];
  children: ReactNode;
}) {
  // It has no id yet.
  const page = { id: "", ancestorIds, placeId };
  if (!publicThrough(usePublicMarks(), page)) return null;
  return (
    <p className="bg-notice-soft rounded-box flex items-center gap-2 p-3 text-sm">
      <Icon name="globe" />
      {children}
    </p>
  );
}
