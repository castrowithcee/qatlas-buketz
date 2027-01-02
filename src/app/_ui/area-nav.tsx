"use client";

import { useTranslations } from "next-intl";
import Link from "next/link";
import { useId } from "react";
import { Icon } from "./icons";
import { useSettingsTitle } from "./nav-titles";
import { currentSetting, entriesOf, type SettingsGroup } from "./settings-nav";

export const NAV_ROW =
  "hover:bg-hover rounded-control min-h-target flex w-full items-center gap-2 px-2 py-1 text-sm";

/** The areas of a frame that takes the place of the sidebar, in groups. */
export function AreaNav({
  groups,
  pathname,
  rowClass = `${NAV_ROW} text-muted aria-[current]:text-fg`,
  onOpen,
}: {
  groups: readonly SettingsGroup[];
  pathname: string;
  rowClass?: string;
  /** Before another page opens. */
  onOpen?: () => void;
}) {
  const id = useId();
  const t = useTranslations("frame");
  const titleOf = useSettingsTitle();
  const all = entriesOf(groups);
  const current = currentSetting(all, pathname);
  // Where nothing can be managed, the head of the frame says so for all of them.
  const isMixed = all.some(({ isReadOnly }) => !isReadOnly);
  return groups.map(({ title, entries }, at) => (
    <div
      key={entries[0]!.href}
      {...(title && { role: "group", "aria-labelledby": `${id}-${at}` })}
      className="flex flex-col gap-0.5"
    >
      {title && (
        <p
          id={`${id}-${at}`}
          className="text-faint px-2 pb-1 text-xs in-[dialog]:px-3 in-[dialog]:pt-2 in-[dialog]:text-sm"
        >
          {t(`settingsGroups.${title}`)}
        </p>
      )}
      {entries.map((entry) => (
        <Link
          key={entry.href}
          href={entry.href}
          aria-current={
            entry === current
              ? pathname === entry.href
                ? "page"
                : "true"
              : undefined
          }
          onClick={onOpen}
          className={`${rowClass} aria-[current]:bg-active aria-[current]:font-semibold`}
        >
          <Icon name={entry.icon} />
          <span className="min-w-0 truncate in-[dialog]:whitespace-normal">
            {titleOf(entry.id)}
          </span>
          {isMixed && entry.isReadOnly && !entry.hasOwn && (
            <span className="text-faint ml-auto shrink-0 text-xs font-normal">
              {t("readOnly")}
            </span>
          )}
        </Link>
      ))}
    </div>
  ));
}
