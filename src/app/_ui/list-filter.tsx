"use client";

import { useLocale, useTranslations } from "next-intl";
import { useState, type ReactNode } from "react";
import { formatTag } from "@/i18n/formats";
import { Icon } from "./icons";
import { useScript } from "./use-script";

/** From this many rows on a list of the sidebar can be filtered. */
export const FILTER_FROM = 10;

/** A list of the sidebar, long ones with a field that filters their rows by name. */
export function Filtered<Row extends { name: string }>({
  title,
  rows,
  keep,
  children,
}: {
  /** Of the area. */
  title: string;
  rows: Row[];
  /** Stays whatever is typed, such as a row that is being renamed. */
  keep?: (row: Row) => boolean;
  children: (shown: Row[]) => ReactNode;
}) {
  const [typed, setTyped] = useState("");
  const hasScript = useScript();
  const t = useTranslations("frame.list");
  const tag = formatTag(useLocale());
  const isOffered = rows.length >= FILTER_FROM || typed !== "";
  const wanted = typed.trim().toLocaleLowerCase(tag);
  const shown = rows.filter(
    (row) => row.name.toLocaleLowerCase(tag).includes(wanted) || keep?.(row),
  );
  return (
    <>
      {isOffered && (
        <label
          className={`border-line bg-bg focus-within:border-control rounded-control text-muted min-h-target my-1 flex shrink-0 items-center gap-2 border px-2 ${hasScript ? "" : "invisible"}`}
        >
          <Icon name="search" className="size-3.5" />
          <input
            type="search"
            value={typed}
            aria-label={t("filter", { title })}
            placeholder={t("filter", { title })}
            autoComplete="off"
            onChange={(event) => setTyped(event.target.value)}
            onKeyDown={(event) => {
              if (event.key !== "Escape" || typed === "") return;
              event.preventDefault();
              event.stopPropagation();
              setTyped("");
            }}
            className="text-fg min-w-0 flex-1 bg-transparent py-1 text-sm"
          />
        </label>
      )}
      {children(shown)}
      {isOffered && (
        <p role="status" className="text-muted px-2 text-sm empty:hidden">
          {shown.length === 0 && t("nothingFound")}
        </p>
      )}
    </>
  );
}
