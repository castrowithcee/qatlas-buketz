import Link from "next/link";
import { Icon } from "./icons";
import { currentSetting, type SettingsEntry } from "./settings-nav";

export const NAV_ROW =
  "hover:bg-hover rounded-control min-h-target flex w-full items-center gap-2 px-2 py-1 text-sm";

/** The areas of a frame that takes the place of the sidebar, in groups. */
export function AreaNav({
  groups,
  pathname,
  rowClass = `${NAV_ROW} text-muted aria-[current]:text-fg`,
  onOpen,
}: {
  groups: readonly (readonly SettingsEntry[])[];
  pathname: string;
  rowClass?: string;
  /** Before another page opens. */
  onOpen?: () => void;
}) {
  const current = currentSetting(groups.flat(), pathname);
  return groups.map((entries) => (
    <div key={entries[0]!.href} className="flex flex-col gap-0.5">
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
            {entry.title}
          </span>
        </Link>
      ))}
    </div>
  ));
}
