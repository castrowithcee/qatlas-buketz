"use client";

import Link from "next/link";
import { ADMIN_PATH } from "@/lib/auth/routes";
import type { NavAccount } from "./account-menu";
import {
  AccountSection,
  BarFrame,
  BarLink,
  SHEET_HEADING,
  SHEET_ROW,
} from "./bar-frame";
import type { DeletedPlace } from "./deleted-workspaces";
import { DeletedWorkspaceList } from "./restore-workspace";
import { Icon } from "./icons";
import type { Modes } from "./mode-switch";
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
import { SymbolTile } from "./symbol";
import {
  administrationStart,
  currentSetting,
  readableAreas,
} from "./settings-nav";

type Props = {
  workspaces: NavWorkspace[];
  deleted: DeletedPlace[];
  selected: NavWorkspace | undefined;
  account: NavAccount;
  pathname: string;
  counts: NavCounts;
  onChoose: (workspaceId: string) => void;
};

/** The bar of whoever works in a workspace. */
export function PhoneBar({ modes, ...props }: Props & { modes: Modes | null }) {
  const { selected, pathname, counts } = props;
  const workspaceId = selected?.id ?? null;
  return (
    <BarFrame
      modes={modes}
      unread={counts.unread}
      isMoreCurrent={
        !!selected && !!currentSetting(readableAreas(selected), pathname)
      }
      sheet={(close) => <MoreSheet {...props} onClose={close} />}
    >
      {navEntries(workspaceId)
        .filter((entry) => entry.bar !== undefined)
        .sort((a, b) => a.bar! - b.bar!)
        .map((entry) => (
          <BarLink
            key={entry.title}
            href={entry.href(workspaceId)}
            icon={entry.icon}
            current={currentEntry(
              entry,
              workspaceId,
              pathname,
              selected?.personalPlaces,
            )}
            badge={<CountBadge of={entry} counts={counts} />}
          >
            {entry.short && (
              <span className="sr-only">
                {entry.title.slice(0, -entry.short.length)}
              </span>
            )}
            {entry.short ?? entry.title}
            <CountText of={entry} counts={counts} />
          </BarLink>
        ))}
    </BarFrame>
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
  const administration = selected && administrationStart(selected);
  const readable = selected ? readableAreas(selected) : [];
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
      className={`${SHEET_ROW} relative`}
    >
      <Icon name={item.icon} />
      <span className="min-w-0 flex-1 break-words">
        {item.title}
        <CountText of={item} counts={counts} />
      </span>
      <CountBadge of={item} counts={counts} />
    </Link>
  );
  const link = (
    href: string,
    title: string,
    current: "page" | "true" | undefined = currentPlace(pathname, href),
  ) => (
    <Link
      key={href}
      href={href}
      aria-current={current}
      onClick={onClose}
      className={SHEET_ROW}
    >
      {title}
    </Link>
  );
  return (
    <Sheet title="Mehr" onClose={onClose} footer={null}>
      <div>{rest.filter((item) => item.count).map(entry)}</div>
      <section>
        <h3 className={SHEET_HEADING}>Workspace</h3>
        {!selected && (
          <p className="text-muted px-3 text-sm">Noch kein Workspace.</p>
        )}
        {workspaces.map(({ id, name }) => (
          <button
            key={id}
            type="button"
            aria-pressed={id === workspaceId}
            className={SHEET_ROW}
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
          {readable.map((area) =>
            link(
              area.href,
              area.title,
              currentPlace(pathname, area.href) ??
                (area === currentSetting(readable, pathname)
                  ? "true"
                  : undefined),
            ),
          )}
          {administration && link(administration.href, "Verwaltung")}
        </div>
      )}
      <AccountSection account={account} pathname={pathname} onClose={onClose} />
    </Sheet>
  );
}
