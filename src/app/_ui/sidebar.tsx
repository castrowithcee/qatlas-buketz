"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import type { Ref } from "react";
import { ADMIN_PATH } from "@/lib/auth/routes";
import { AccountMenu, type NavAccount } from "./account-menu";
import { Button } from "./button";
import { Icon } from "./icons";
import { Menu } from "./menu";
import {
  currentEntry,
  currentPlace,
  NAV_ENTRIES,
  type NavEntry,
  type NavWorkspace,
} from "./nav-entries";
import { ProjectLinks, TeamspaceLinks } from "./nav-places";
import { UnreadBadge, UnreadText } from "./unread";
import { Mark } from "./workspace-mark";
import { workspaceSettings } from "./workspace-settings";

const ROW =
  "hover:bg-hover aria-[current]:bg-active rounded-control min-h-target relative flex w-full items-center gap-2 px-2 py-1 text-sm aria-[current]:font-semibold";

function EntryLink({
  entry,
  workspaceId,
  pathname,
  unread,
}: {
  entry: NavEntry;
  workspaceId: string | null;
  pathname: string;
  unread: number;
}) {
  const count = entry.count === "unread" ? unread : 0;
  return (
    <Link
      href={entry.href(workspaceId)}
      aria-current={currentEntry(entry, workspaceId, pathname)}
      className={`${ROW} ${entry.places ? "text-fg font-semibold" : "text-muted aria-[current]:text-fg"}`}
    >
      {!entry.places && <Icon name={entry.icon} />}
      <span className="min-w-0 break-words">
        {entry.title}
        <UnreadText count={count} />
      </span>
      <UnreadBadge count={count} />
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
      <span className="min-w-0 truncate">{selected.name}</span>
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
  unread,
  collapseRef,
  onCollapse,
  onChoose,
}: {
  workspaces: NavWorkspace[];
  selected: NavWorkspace | undefined;
  account: NavAccount;
  pathname: string;
  unread: number;
  collapseRef: Ref<HTMLButtonElement>;
  onCollapse: () => void;
  onChoose: (workspaceId: string) => void;
}) {
  const entries = (section: NavEntry["section"]) =>
    NAV_ENTRIES.filter((entry) => entry.section === section);
  const link = (entry: NavEntry) => (
    <EntryLink
      key={entry.title}
      entry={entry}
      workspaceId={selected?.id ?? null}
      pathname={pathname}
      unread={unread}
    />
  );
  return (
    <div
      role="group"
      aria-label="Seitenleiste"
      className="hidden min-h-0 flex-1 flex-col md:flex"
    >
      <div className="flex flex-col gap-0.5 p-2 pb-0">
        <div className="flex items-center gap-1">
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
      <div className="flex min-h-0 flex-1 flex-col gap-3.5 overflow-y-auto p-2">
        {entries("places").map((entry) => (
          <div key={entry.title}>
            {link(entry)}
            {selected && entry.places === "projects" && (
              <ProjectLinks workspace={selected} pathname={pathname} />
            )}
            {selected && entry.places === "teamspaces" && (
              <TeamspaceLinks workspace={selected} pathname={pathname} />
            )}
          </div>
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
