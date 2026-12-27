"use client";

import Link from "next/link";
import { useRef, useState } from "react";
import {
  ACCOUNT_PATH,
  ADMIN_OVERVIEW_PATH,
  ADMIN_PATH,
} from "@/lib/auth/routes";
import type { NavAccount } from "./account-menu";
import type { DeletedPlace } from "./deleted-workspaces";
import { DeletedWorkspaceList } from "./restore-workspace";
import { Icon } from "./icons";
import {
  currentEntry,
  currentPlace,
  navEntries,
  type NavCounts,
  type NavEntry,
  type NavWorkspace,
} from "./nav-entries";
import { CountBadge, CountText } from "./nav-count";
import { Sheet } from "./sheet";
import { SignOutButton } from "./sign-out-button";
import { useHeightVar } from "./use-height-var";
import { ThemeSwitch } from "./theme-switch";
import { UnreadBadge, UnreadText } from "./unread";
import { SymbolTile } from "./symbol";
import { readableAreas, workspaceSettings } from "./settings-nav";

const ITEM =
  "text-muted aria-[current]:text-accent relative flex min-h-14 w-full min-w-0 flex-col items-center justify-center gap-1 px-px py-1 text-center text-xs aria-[current]:font-semibold";
const ROW =
  "hover:bg-hover aria-[current]:bg-active rounded-control flex min-h-12 w-full items-center gap-3 px-3 py-1 text-left text-base aria-[current]:font-semibold";

type Props = {
  workspaces: NavWorkspace[];
  deleted: DeletedPlace[];
  selected: NavWorkspace | undefined;
  account: NavAccount;
  pathname: string;
  counts: NavCounts;
  onChoose: (workspaceId: string) => void;
};

/** The bar at the bottom of a phone; what has no place in it is in the sheet behind "Mehr". */
export function PhoneBar(props: Props) {
  const { selected, pathname, counts } = props;
  const [isOpen, setOpen] = useState(false);
  const workspaceId = selected?.id ?? null;
  const bar = useRef<HTMLUListElement>(null);
  useHeightVar(bar, "--phone-bar");
  return (
    <>
      <ul ref={bar} aria-label="Menüleiste" className="flex md:hidden">
        {navEntries(workspaceId)
          .filter((entry) => entry.bar !== undefined)
          .sort((a, b) => a.bar! - b.bar!)
          .map((entry) => (
            <li key={entry.title} className="min-w-0 flex-1">
              <Link
                href={entry.href(workspaceId)}
                aria-current={currentEntry(
                  entry,
                  workspaceId,
                  pathname,
                  selected?.personalPlaces,
                )}
                className={ITEM}
              >
                <Icon name={entry.icon} className="size-5" />
                <span className="max-w-full break-words hyphens-auto">
                  {entry.short && (
                    <span className="sr-only">
                      {entry.title.slice(0, -entry.short.length)}
                    </span>
                  )}
                  {entry.short ?? entry.title}
                  <CountText of={entry} counts={counts} />
                </span>
                <CountBadge of={entry} counts={counts} />
              </Link>
            </li>
          ))}
        <li className="min-w-0 flex-1">
          <button
            type="button"
            aria-haspopup="dialog"
            className={ITEM}
            onClick={() => setOpen(true)}
          >
            <Icon name="menu" className="size-5" />
            <span>
              Mehr
              <UnreadText count={counts.unread} />
            </span>
            <UnreadBadge count={counts.unread} />
          </button>
        </li>
      </ul>
      {isOpen && <MoreSheet {...props} onClose={() => setOpen(false)} />}
    </>
  );
}

function MoreSheet({
  workspaces,
  deleted,
  selected,
  account,
  pathname,
  counts,
  onChoose,
  onClose,
}: Props & { onClose: () => void }) {
  const workspaceId = selected?.id ?? null;
  const settings = selected && workspaceSettings(selected)[0];
  const rest = navEntries(workspaceId, selected?.hasPersonal).filter(
    (entry) => entry.bar === undefined,
  );
  const entry = (item: NavEntry) => (
    <Link
      key={item.title}
      href={item.href(workspaceId)}
      aria-current={currentEntry(
        item,
        workspaceId,
        pathname,
        selected?.personalPlaces,
      )}
      onClick={onClose}
      className={`${ROW} relative`}
    >
      <Icon name={item.icon} />
      <span className="min-w-0 flex-1 break-words">
        {item.title}
        <CountText of={item} counts={counts} />
      </span>
      <CountBadge of={item} counts={counts} />
    </Link>
  );
  const link = (href: string, title: string) => (
    <Link
      key={href}
      href={href}
      aria-current={currentPlace(pathname, href)}
      onClick={onClose}
      className={ROW}
    >
      {title}
    </Link>
  );
  const heading = "text-faint px-3 pt-2 pb-1 text-sm";
  return (
    <Sheet title="Mehr" onClose={onClose} footer={null}>
      <div>{rest.filter((item) => item.count).map(entry)}</div>
      <section>
        <h3 className={heading}>Workspace</h3>
        {!selected && (
          <p className="text-muted px-3 text-sm">Noch kein Workspace.</p>
        )}
        {workspaces.map(({ id, name }) => (
          <button
            key={id}
            type="button"
            aria-pressed={id === workspaceId}
            className={ROW}
            onClick={() => {
              onClose();
              onChoose(id);
            }}
          >
            <SymbolTile kind="workspace" id={id} name={name} size="mark" />
            <span className="min-w-0 flex-1 wrap-anywhere">{name}</span>
            {id === workspaceId && <Icon name="check" />}
          </button>
        ))}
        {account.admin && link(ADMIN_PATH, "Workspace anlegen")}
        <DeletedWorkspaceList workspaces={deleted} onRestored={onClose} />
      </section>
      {rest.some((item) => !item.count) && (
        <div>{rest.filter((item) => !item.count).map(entry)}</div>
      )}
      {selected && (
        <div>
          {readableAreas(selected).map(({ href, title }) => link(href, title))}
          {settings && link(settings.href, "Einstellungen")}
        </div>
      )}
      <section className="flex flex-col">
        <h3 className={heading}>{account.name}</h3>
        <div className="px-3 pb-2">
          {/* Its own name: the account page has the same radio buttons. */}
          <ThemeSwitch initial="system" name="theme-more" />
        </div>
        {link(ACCOUNT_PATH, "Persönliche Einstellungen")}
        {account.admin && (
          <Link href={ADMIN_OVERVIEW_PATH} onClick={onClose} className={ROW}>
            Instanzverwaltung
          </Link>
        )}
        <div className="px-3 pt-2">
          <SignOutButton accountId={account.id} />
        </div>
      </section>
    </Sheet>
  );
}
