"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useSyncExternalStore, type Ref } from "react";
import { ADMIN_PATH } from "@/lib/auth/routes";
import { AccountMenu, type NavAccount } from "./account-menu";
import { Button } from "./button";
import type { DeletedPlace } from "./deleted-workspaces";
import type { DevicePrefs } from "./device-prefs";
import { Icon } from "./icons";
import { Menu } from "./menu";
import { useRestoreWorkspace } from "./restore-workspace";
import {
  currentEntry,
  navEntries,
  type NavCounts,
  type NavEntry,
  type NavWorkspace,
} from "./nav-entries";
import { BaseLinks, ProjectLinks, TeamspaceLinks } from "./nav-places";
import { AddPlace, useRowActions, type RowActions } from "./sidebar-actions";
import { CountBadge, CountText } from "./nav-count";
import { SymbolTile } from "./symbol";
import { workspaceSettings } from "./settings-nav";

const ROW =
  "hover:bg-hover aria-[current]:bg-active rounded-control min-h-target relative flex w-full items-center gap-2 px-2 py-1 text-sm aria-[current]:font-semibold";

/** The heading of a group: its fold, the link to its overview and "+". */
function PlaceGroup({
  entry,
  workspace,
  pathname,
  open,
  onToggle,
  rows,
}: {
  entry: NavEntry;
  workspace: NavWorkspace | undefined;
  pathname: string;
  open: boolean;
  onToggle: (open: boolean) => void;
  rows: RowActions;
}) {
  const kind = (
    { projects: "project", teamspaces: "teamspace", bases: "base" } as const
  )[entry.places!];
  const workspaceId = workspace?.id ?? null;
  const allowed = {
    project: workspace?.canCreate,
    teamspace: workspace?.canCreateTeamspace,
    base: workspace?.canCreateBase,
  }[kind];
  return (
    <div>
      {/* Folded, the group stands for what is open below it. */}
      <div
        data-drag-row
        className={`group hover:bg-hover rounded-control flex items-center ${open ? "has-[[aria-current=page]]:bg-active" : "has-[[aria-current]]:bg-active"}`}
      >
        {workspace && (
          <button
            type="button"
            aria-expanded={open}
            aria-label={`${entry.title} auf- oder zuklappen`}
            data-drag-unfold
            onClick={() => onToggle(!open)}
            className="rounded-control text-muted hover:text-fg min-h-target flex min-w-[24px] shrink-0 items-center justify-center pointer-coarse:min-w-[44px]"
          >
            <Icon
              name="chevron"
              className={`size-3 ${open ? "" : "-rotate-90"}`}
            />
          </button>
        )}
        <Link
          href={entry.href(workspaceId)}
          aria-current={currentEntry(
            entry,
            workspaceId,
            pathname,
            workspace?.personalPlaces,
          )}
          className="min-h-target flex min-w-0 flex-1 items-center px-1 py-1 text-sm font-semibold"
        >
          <span className="min-w-0 truncate">{entry.title}</span>
        </Link>
        {allowed && (
          <AddPlace
            label={
              {
                project: "Neues Projekt anlegen",
                teamspace: "Neuen Teamspace anlegen",
                base: "Neue Base anlegen",
              }[kind]
            }
            onClick={() => {
              onToggle(true);
              void rows.create(kind);
            }}
          />
        )}
      </div>
      {workspace && open && kind === "project" && (
        <ProjectLinks workspace={workspace} pathname={pathname} rows={rows} />
      )}
      {workspace && open && kind === "teamspace" && (
        <TeamspaceLinks workspace={workspace} pathname={pathname} rows={rows} />
      )}
      {workspace && open && kind === "base" && (
        <BaseLinks workspace={workspace} pathname={pathname} rows={rows} />
      )}
    </div>
  );
}

const never = () => () => {};

/** Only after hydration: the server does not know the keyboard, and without a script no key works. */
function SearchKey() {
  const key = useSyncExternalStore(
    never,
    () => (/Mac|iPhone|iPad/.test(navigator.platform) ? "⌘ K" : "Strg K"),
    () => null,
  );
  return (
    key && (
      <kbd aria-hidden="true" className="text-faint ml-auto font-sans text-xs">
        {key}
      </kbd>
    )
  );
}

function EntryLink({
  entry,
  workspaceId,
  pathname,
  counts,
  onSearch,
  personalPlaces,
}: {
  entry: NavEntry;
  personalPlaces: string[] | undefined;
  workspaceId: string | null;
  pathname: string;
  counts: NavCounts;
  onSearch: () => void;
}) {
  return (
    <Link
      {...(entry.quickSearch && {
        "aria-keyshortcuts": "Control+K Meta+K",
        // With a key held the browser does what it does with a link.
        onClick: (event) => {
          if (event.button !== 0 || event.metaKey || event.ctrlKey) return;
          if (event.shiftKey || event.altKey) return;
          event.preventDefault();
          onSearch();
        },
      })}
      href={entry.href(workspaceId)}
      aria-current={currentEntry(entry, workspaceId, pathname, personalPlaces)}
      className={`${ROW} text-muted aria-[current]:text-fg`}
    >
      <Icon name={entry.icon} />
      <span className="min-w-0 truncate">
        {entry.title}
        <CountText of={entry} counts={counts} />
      </span>
      <CountBadge of={entry} counts={counts} />
      {entry.quickSearch && <SearchKey />}
    </Link>
  );
}

const RESTORE = "restore:";

export function WorkspaceSwitcher({
  workspaces,
  deleted = [],
  selected,
  admin,
  onChoose,
  onRestore,
}: {
  workspaces: NavWorkspace[];
  deleted?: DeletedPlace[];
  /** Missing: all the account has are deleted ones. */
  selected: NavWorkspace | undefined;
  admin: boolean;
  onChoose: (workspaceId: string) => void;
  onRestore?: (workspace: DeletedPlace) => void;
}) {
  const router = useRouter();
  return (
    <Menu
      label="Workspace wechseln"
      look="quiet"
      className="text-fg! min-w-0 flex-1 justify-start! px-2! text-left"
      items={[
        ...workspaces.map(({ id, name }) => ({
          id,
          label: (
            <span className="flex items-center gap-2">
              <SymbolTile kind="workspace" id={id} name={name} size="mark" />
              <span className="min-w-0 wrap-anywhere">{name}</span>
            </span>
          ),
          checked: id === selected?.id,
        })),
        ...deleted.map(({ id, name, left }, at) => ({
          id: `${RESTORE}${id}`,
          group: "Gelöscht",
          separated: at === 0,
          label: (
            <span className="flex flex-wrap items-center gap-x-2">
              <span className="flex min-w-0 flex-1 flex-col">
                <span className="wrap-anywhere">{name}</span>
                <span className="text-muted text-xs">{left}</span>
              </span>
              <span className="text-accent">Zurückholen</span>
            </span>
          ),
        })),
        ...(admin
          ? [
              {
                id: ADMIN_PATH,
                label: "Workspace anlegen",
                icon: "plus" as const,
                separated: true,
              },
            ]
          : []),
      ]}
      onSelect={(id) => {
        if (id === ADMIN_PATH) router.push(ADMIN_PATH);
        else if (id.startsWith(RESTORE)) {
          onRestore?.(deleted.find((one) => RESTORE + one.id === id)!);
        } else onChoose(id);
      }}
    >
      {selected && (
        <SymbolTile
          kind="workspace"
          id={selected.id}
          name={selected.name}
          size="mark"
        />
      )}
      <span className="min-w-0 truncate" title={selected?.name}>
        {selected?.name ?? "Kein Workspace"}
      </span>
      <Icon name="chevronsUpDown" className="text-muted size-3.5" />
    </Menu>
  );
}

export function Sidebar({
  workspaces,
  deleted,
  selected,
  account,
  pathname,
  counts,
  closed,
  onFold,
  collapseRef,
  onCollapse,
  onChoose,
  onSearch,
}: {
  workspaces: NavWorkspace[];
  deleted: DeletedPlace[];
  selected: NavWorkspace | undefined;
  account: NavAccount;
  pathname: string;
  counts: NavCounts;
  closed: DevicePrefs["closed"];
  onFold: (places: keyof DevicePrefs["closed"], open: boolean) => void;
  collapseRef: Ref<HTMLButtonElement>;
  onCollapse: () => void;
  onChoose: (workspaceId: string) => void;
  onSearch: () => void;
}) {
  const rows = useRowActions(selected, pathname);
  const restore = useRestoreWorkspace();
  const settings = selected && workspaceSettings(selected)[0];
  const entries = (section: NavEntry["section"]) =>
    navEntries(selected?.id ?? null, selected?.hasPersonal).filter(
      (entry) => entry.section === section,
    );
  const link = (entry: NavEntry) => (
    <EntryLink
      key={entry.title}
      entry={entry}
      workspaceId={selected?.id ?? null}
      personalPlaces={selected?.personalPlaces}
      pathname={pathname}
      counts={counts}
      onSearch={onSearch}
    />
  );
  return (
    <div
      role="group"
      aria-label="Seitenleiste"
      className="hidden min-h-0 flex-1 flex-col md:flex"
    >
      <div className="flex flex-col gap-0.5 p-2 pb-0">
        <div className="group flex items-center gap-1">
          {selected || deleted.length > 0 ? (
            <WorkspaceSwitcher
              workspaces={workspaces}
              deleted={deleted}
              selected={selected}
              admin={account.admin}
              onChoose={onChoose}
              onRestore={restore.ask}
            />
          ) : (
            <p className="text-muted min-w-0 flex-1 px-2 text-sm">
              Noch kein Workspace.
            </p>
          )}
          {rows.workspaceMenu()}
          <Button
            ref={collapseRef}
            look="quiet"
            icon="panelLeft"
            label="Seitenleiste einklappen"
            title="Seitenleiste einklappen (Strg+B)"
            aria-keyshortcuts="Control+B Meta+B"
            onClick={onCollapse}
          />
        </div>
        {!selected && account.admin && (
          <Link href={ADMIN_PATH} className={`${ROW} text-muted`}>
            <Icon name="plus" />
            Workspace anlegen
          </Link>
        )}
        {entries("top").map(link)}
      </div>
      {restore.sheet}
      {/* Above the rows, which come and go with every reload. */}
      {rows.messages}
      <div className="flex min-h-0 flex-1 flex-col gap-3.5 overflow-y-auto p-2">
        {entries("places").map((entry) => (
          <PlaceGroup
            key={entry.title}
            entry={entry}
            workspace={selected}
            pathname={pathname}
            open={!closed[entry.places!]}
            onToggle={(open) => onFold(entry.places!, open)}
            rows={rows}
          />
        ))}
        {entries("rest").length > 0 && <div>{entries("rest").map(link)}</div>}
      </div>
      <div className="border-line flex flex-col gap-0.5 border-t p-2">
        {settings && (
          <Link href={settings.href} className={`${ROW} text-muted`}>
            <Icon name="settings" />
            Einstellungen
          </Link>
        )}
        <AccountMenu account={account} />
      </div>
    </div>
  );
}
