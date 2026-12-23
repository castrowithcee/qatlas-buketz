"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, type Ref } from "react";
import { ADMIN_PATH } from "@/lib/auth/routes";
import { AccountMenu, type NavAccount } from "./account-menu";
import { Button } from "./button";
import {
  remember,
  SIDEBAR_CLOSED_COOKIES,
  type DevicePrefs,
} from "./device-prefs";
import { Icon } from "./icons";
import { Menu } from "./menu";
import {
  currentEntry,
  currentPlace,
  navEntries,
  type NavCounts,
  type NavEntry,
  type NavWorkspace,
} from "./nav-entries";
import { ProjectLinks, TeamspaceLinks } from "./nav-places";
import { AddPlace, useRowActions, type RowActions } from "./sidebar-actions";
import { CountBadge, CountText } from "./nav-count";
import { Mark } from "./workspace-mark";
import { workspaceSettings } from "./workspace-settings";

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
  const kind = entry.places === "projects" ? "project" : "teamspace";
  const workspaceId = workspace?.id ?? null;
  const allowed =
    kind === "project" ? workspace?.canCreate : workspace?.canCreateTeamspace;
  return (
    <div>
      {/* Folded, the group stands for what is open below it. */}
      <div
        className={`group hover:bg-hover rounded-control flex items-center ${open ? "has-[[aria-current=page]]:bg-active" : "has-[[aria-current]]:bg-active"}`}
      >
        {workspace && (
          <button
            type="button"
            aria-expanded={open}
            aria-label={`${entry.title} auf- oder zuklappen`}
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
          aria-current={currentEntry(entry, workspaceId, pathname)}
          className="min-h-target flex min-w-0 flex-1 items-center px-1 py-1 text-sm font-semibold"
        >
          <span className="min-w-0 truncate">{entry.title}</span>
        </Link>
        {allowed && (
          <AddPlace
            label={
              kind === "project"
                ? "Neues Projekt anlegen"
                : "Neuen Teamspace anlegen"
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
    </div>
  );
}

function EntryLink({
  entry,
  workspaceId,
  pathname,
  counts,
}: {
  entry: NavEntry;
  workspaceId: string | null;
  pathname: string;
  counts: NavCounts;
}) {
  return (
    <Link
      href={entry.href(workspaceId)}
      aria-current={currentEntry(entry, workspaceId, pathname)}
      className={`${ROW} text-muted aria-[current]:text-fg`}
    >
      <Icon name={entry.icon} />
      <span className="min-w-0 truncate">
        {entry.title}
        <CountText of={entry} counts={counts} />
      </span>
      <CountBadge of={entry} counts={counts} />
    </Link>
  );
}

export function WorkspaceSwitcher({
  workspaces,
  selected,
  admin,
  onChoose,
}: {
  workspaces: NavWorkspace[];
  selected: NavWorkspace;
  admin: boolean;
  onChoose: (workspaceId: string) => void;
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
              <Mark name={name} />
              <span className="min-w-0 wrap-anywhere">{name}</span>
            </span>
          ),
          checked: id === selected.id,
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
        else onChoose(id);
      }}
    >
      <Mark name={selected.name} />
      <span className="min-w-0 truncate" title={selected.name}>
        {selected.name}
      </span>
      <Icon name="chevronsUpDown" className="text-muted size-3.5" />
    </Menu>
  );
}

function SettingsMenu({
  workspace,
  pathname,
}: {
  workspace: NavWorkspace;
  pathname: string;
}) {
  const router = useRouter();
  const pages = workspaceSettings(workspace);
  const open = pages.find(({ href }) => currentPlace(pathname, href));
  return (
    <Menu
      label={`Einstellungen von ${workspace.name}`}
      look="quiet"
      className={`w-full justify-start! px-2! text-left ${open ? "bg-active text-fg! font-semibold" : ""}`}
      items={pages.map(({ title, href }) => ({
        id: href,
        label: title,
        checked: open ? href === open.href : undefined,
      }))}
      onSelect={(href) => router.push(href)}
    >
      <Icon name="settings" />
      <span className="min-w-0 flex-1">Einstellungen</span>
    </Menu>
  );
}

export function Sidebar({
  workspaces,
  selected,
  account,
  pathname,
  counts,
  initialClosed,
  collapseRef,
  onCollapse,
  onChoose,
}: {
  workspaces: NavWorkspace[];
  selected: NavWorkspace | undefined;
  account: NavAccount;
  pathname: string;
  counts: NavCounts;
  initialClosed: DevicePrefs["closed"];
  collapseRef: Ref<HTMLButtonElement>;
  onCollapse: () => void;
  onChoose: (workspaceId: string) => void;
}) {
  const [closed, setClosed] = useState(initialClosed);
  const rows = useRowActions(selected, pathname);
  function fold(places: keyof DevicePrefs["closed"], open: boolean) {
    remember(SIDEBAR_CLOSED_COOKIES[places], open ? "0" : "1");
    setClosed((now) => ({ ...now, [places]: !open }));
  }
  const entries = (section: NavEntry["section"]) =>
    navEntries(selected?.id ?? null).filter(
      (entry) => entry.section === section,
    );
  const link = (entry: NavEntry) => (
    <EntryLink
      key={entry.title}
      entry={entry}
      workspaceId={selected?.id ?? null}
      pathname={pathname}
      counts={counts}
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
          {selected ? (
            <WorkspaceSwitcher
              workspaces={workspaces}
              selected={selected}
              admin={account.admin}
              onChoose={onChoose}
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
            onToggle={(open) => fold(entry.places!, open)}
            rows={rows}
          />
        ))}
        {entries("rest").length > 0 && <div>{entries("rest").map(link)}</div>}
      </div>
      <div className="border-line flex flex-col gap-0.5 border-t p-2">
        {selected && <SettingsMenu workspace={selected} pathname={pathname} />}
        <AccountMenu account={account} />
      </div>
    </div>
  );
}
