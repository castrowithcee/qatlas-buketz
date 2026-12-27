"use client";

import Link from "next/link";
import { useRef, useState, type ReactNode } from "react";
import { ACCOUNT_PATH, NOTIFICATIONS_PATH } from "@/lib/auth/routes";
import type { NavAccount } from "./account-menu";
import { Icon, type IconName } from "./icons";
import { ModeBarItem, type Modes } from "./mode-switch";
import { currentPlace } from "./nav-entries";
import { SignOutButton } from "./sign-out-button";
import { ThemeSwitch } from "./theme-switch";
import { UnreadBadge, UnreadText } from "./unread";
import { useHeightVar } from "./use-height-var";

export const BAR_ITEM =
  "text-muted aria-[current]:text-accent in-data-instance:aria-[current]:text-fg relative flex min-h-14 w-full min-w-0 flex-col items-center justify-center gap-1 px-px py-1 text-center text-xs aria-[current]:font-semibold";
export const SHEET_ROW =
  "hover:bg-hover aria-[current]:bg-active rounded-control flex min-h-12 w-full items-center gap-3 px-3 py-1 text-left text-base aria-[current]:font-semibold";
export const SHEET_HEADING = "text-faint px-3 pt-2 pb-1 text-sm";

export function BarLink({
  href,
  icon,
  current,
  badge,
  children,
}: {
  href: string;
  icon: IconName;
  current: "page" | "true" | undefined;
  badge?: ReactNode;
  children: ReactNode;
}) {
  return (
    <li className="min-w-0 flex-1">
      <Link href={href} aria-current={current} className={BAR_ITEM}>
        <Icon name={icon} className="size-5" />
        <span className="max-w-full break-words hyphens-auto">{children}</span>
        {badge}
      </Link>
    </li>
  );
}

/** The bar at the bottom of a phone; what has no place in it is in the sheet behind "Mehr". */
export function BarFrame({
  children,
  unread,
  isMoreCurrent = false,
  sheet,
  modes,
}: {
  children: ReactNode;
  /** Of the notifications in the sheet. */
  unread: number;
  /** Whether the sheet leads to the shown page. */
  isMoreCurrent?: boolean;
  sheet: (close: () => void) => ReactNode;
  modes: Modes | null;
}) {
  const [isOpen, setOpen] = useState(false);
  const bar = useRef<HTMLUListElement>(null);
  useHeightVar(bar, "--phone-bar");
  return (
    <>
      <ul ref={bar} aria-label="Menüleiste" className="flex md:hidden">
        {children}
        <li className="min-w-0 flex-1">
          <button
            type="button"
            aria-haspopup="dialog"
            aria-current={isMoreCurrent ? "true" : undefined}
            className={BAR_ITEM}
            onClick={() => setOpen(true)}
          >
            <Icon name="menu" className="size-5" />
            <span>
              Mehr
              <UnreadText count={unread} />
            </span>
            <UnreadBadge count={unread} />
          </button>
        </li>
        {modes && <ModeBarItem modes={modes} className={BAR_ITEM} />}
      </ul>
      {isOpen && sheet(() => setOpen(false))}
    </>
  );
}

/** The last part of the sheet. */
export function AccountSection({
  account,
  pathname,
  unread,
  onClose,
}: {
  account: NavAccount;
  pathname: string;
  /** Missing where the notifications have a place of their own. */
  unread?: number;
  onClose: () => void;
}) {
  return (
    <section className="flex flex-col">
      <h3 className={SHEET_HEADING}>{account.name}</h3>
      <div className="px-3 pb-2">
        {/* Its own name: the account page has the same radio buttons. */}
        <ThemeSwitch initial="system" name="theme-more" />
      </div>
      {unread !== undefined && (
        <Link
          href={NOTIFICATIONS_PATH}
          aria-current={currentPlace(pathname, NOTIFICATIONS_PATH)}
          onClick={onClose}
          className={`${SHEET_ROW} relative`}
        >
          <span className="min-w-0 flex-1 break-words">
            Hinweise
            <UnreadText count={unread} />
          </span>
          <UnreadBadge count={unread} />
        </Link>
      )}
      <Link
        href={ACCOUNT_PATH}
        aria-current={currentPlace(pathname, ACCOUNT_PATH)}
        onClick={onClose}
        className={SHEET_ROW}
      >
        Persönliche Einstellungen
      </Link>
      <div className="px-3 pt-2">
        <SignOutButton accountId={account.id} />
      </div>
    </section>
  );
}
