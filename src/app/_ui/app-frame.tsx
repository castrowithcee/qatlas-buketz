"use client";

import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useEffect, useRef, useState, type ReactNode } from "react";
import {
  ADMIN_OVERVIEW_PATH,
  HOME_PATH,
  isInspectionPath,
  projectOfPath,
} from "@/lib/auth/routes";
import type { ShownSymbols } from "@/lib/symbols/rules";
import type { NavAccount } from "./account-menu";
import {
  areaOf,
  pathnameOf,
  shownArea,
  useLastPages,
  useRememberPage,
} from "./app-return";
import { AreaBar } from "./area-bar";
import { Button } from "./button";
import { useUnreadMessages } from "./chat/use-unread-messages";
import { CONTENT_ID } from "./content-id";
import type { DeletedPlace } from "./deleted-workspaces";
import { EdgeBack } from "./edge-back";
import {
  lastWorkspace,
  remember,
  SIDEBAR_CLOSED_COOKIES,
  SIDEBAR_COLLAPSED_COOKIE,
  SIDEBAR_WIDTH_COOKIE,
  WORKSPACE_COOKIE,
  type DevicePrefs,
} from "./device-prefs";
import { InstanceBar, InstanceSidebar, InstanceStrip } from "./instance-frame";
import { useInstanceTrouble } from "./instance-trouble";
import { ModeButton, ModeSwitch, type Modes } from "./mode-switch";
import { workspaceHome, type NavWorkspace } from "./nav-entries";
import { useOpenTaskCount } from "./open-tasks";
import { OwnPlacesProvider } from "./own-places";
import { PhoneBar } from "./phone-bar";
import { usePlaceChanges } from "./place-changes";
import { useQuickSearch } from "./search/use-quick-search";
import { administrationStart, settingsFrame } from "./settings-nav";
import { SettingsSidebar, SettingsTabs } from "./settings-sidebar";
import { Sidebar } from "./sidebar";
import { SidebarGrip } from "./sidebar-grip";
import { SymbolFrame } from "./symbol-frame";
import { UndoHost } from "./undo";
import { useUnreadCount } from "./unread";
import { useAppBadge } from "./app-badge";
import { WorkspaceSidebar, WorkspaceStrip } from "./workspace-frame";

const IN_A_WORKSPACE = /^\/workspaces\/([^/]+)(\/|$)/;
const TYPING =
  'input, textarea, select, [contenteditable]:not([contenteditable="false"])';

/** The workspace of the address, else the one last chosen on this device, else the first. */
function useWorkspace(
  workspaces: NavWorkspace[],
  pathname: string,
  stored: string | null,
) {
  const id = IN_A_WORKSPACE.exec(pathname)?.[1];
  const opened = workspaces.find((workspace) => workspace.id === id);
  const [chosen, setChosen] = useState(stored);
  if (opened && opened.id !== chosen) setChosen(opened.id);
  useEffect(() => {
    if (chosen) remember(WORKSPACE_COOKIE, chosen);
  }, [chosen]);
  return {
    selected: opened ?? lastWorkspace(workspaces, chosen),
    choose: setChosen,
  };
}

/** Width and visibility of the sidebar; Strg+B folds it, except while typing. */
function useSidebar(prefs: DevicePrefs) {
  const [width, setWidth] = useState(prefs.width);
  const [collapsed, setCollapsed] = useState(prefs.collapsed);
  const nav = useRef<HTMLElement>(null);
  const collapseButton = useRef<HTMLButtonElement>(null);
  const expandButton = useRef<HTMLButtonElement>(null);
  const moveFocus = useRef(false);

  function toggle() {
    const focused = document.activeElement;
    // The button in use disappears; the other one takes the focus.
    moveFocus.current =
      !!nav.current?.contains(focused) || focused === expandButton.current;
    remember(SIDEBAR_COLLAPSED_COOKIE, collapsed ? "0" : "1");
    setCollapsed(!collapsed);
  }
  useEffect(() => {
    if (!moveFocus.current) return;
    moveFocus.current = false;
    (collapsed ? expandButton : collapseButton).current?.focus();
  }, [collapsed]);
  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      if (event.key.toLowerCase() !== "b" || !(event.ctrlKey || event.metaKey))
        return;
      if (event.altKey || event.shiftKey || event.defaultPrevented) return;
      // There it makes text bold.
      if (event.target instanceof Element && event.target.closest(TYPING))
        return;
      event.preventDefault();
      toggle();
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });
  return {
    width,
    setWidth,
    collapsed,
    toggle,
    nav,
    collapseButton,
    expandButton,
  };
}

/**
 * Whether the page belongs to working or to the instance, where the ways between both and out of the
 * settings lead, and what this page adds to that.
 */
function useAreas({
  account,
  workspaces,
  selected,
  pathname,
}: {
  account: NavAccount;
  workspaces: NavWorkspace[];
  selected: NavWorkspace | undefined;
  pathname: string;
}) {
  const search = useSearchParams().toString();
  const address = search ? `${pathname}?${search}` : pathname;
  const isSettings = (path: string) => settingsFrame(path, workspaces) !== null;
  const last = useLastPages(account.id);
  const opened = areaOf(pathname);
  const hasWorkspace = workspaces.length > 0;
  const { admin } = account;
  const canSwitch = admin && hasWorkspace;
  useRememberPage({
    accountId: account.id,
    address,
    // For everybody else there is nothing at an address of the instance.
    area: opened === "instance" && !admin ? null : opened,
    isSettings: isSettings(pathname),
  });
  const hasTrouble = useInstanceTrouble(
    pathname,
    canSwitch && !!account.hasTotp,
  );
  const area = shownArea(pathname, { admin, hasWorkspace }, last.area);
  const home =
    admin && !hasWorkspace
      ? ADMIN_OVERVIEW_PATH
      : // Whether somebody with shared things has a place in the workspace at all, only the start page decides.
        selected && !selected.hasShared
        ? workspaceHome(selected)
        : HOME_PATH;
  const instancePage = last.instance ?? ADMIN_OVERVIEW_PATH;
  const appPage =
    last.app && !isSettings(pathnameOf(last.app)) ? last.app : home;
  // A page that is shown is only remembered after this render.
  const shown = isInspectionPath(pathname) ? null : address;
  const modes: Modes | null = canSwitch
    ? {
        current: area,
        pages: {
          work: (opened === "work" && shown) || (last.work ?? home),
          instance: (opened === "instance" && shown) || instancePage,
        },
        hasTrouble,
      }
    : null;
  return {
    area,
    modes,
    back: {
      href:
        admin && opened === null && last.area === "instance"
          ? instancePage
          : appPage,
      title: area === "instance" ? "Zurück zur Instanz" : "Zurück zur App",
    },
  };
}

/** Folded groups live here, because the settings pages take the sidebar away for a while. */
function useFolds(initial: DevicePrefs["closed"]) {
  const [closed, setClosed] = useState(initial);
  function onFold(places: keyof DevicePrefs["closed"], open: boolean) {
    remember(SIDEBAR_CLOSED_COOKIES[places], open ? "0" : "1");
    setClosed((now) => ({ ...now, [places]: !open }));
  }
  return { closed, onFold };
}

/**
 * The frame of the signed-in pages: a sticky bar at the bottom on small screens, from `md` on a
 * sidebar with the chosen workspace. Settings pages get their own navigation in its place, and the
 * administration of the instance has a frame of its own. Not an access barrier.
 */
export function AppFrame({
  workspaces,
  account,
  prefs,
  symbols,
  deleted = [],
  address = "",
  children,
}: {
  workspaces: NavWorkspace[];
  account: NavAccount;
  prefs: DevicePrefs;
  /** Of all places that the account sees. */
  symbols: ShownSymbols;
  /** Workspaces the account can take back. */
  deleted?: DeletedPlace[];
  /** Where the instance is reached, for its admins. */
  address?: string;
  children: ReactNode;
}) {
  const pathname = usePathname();
  const router = useRouter();
  const unread = useUnreadCount(pathname);
  const { selected, choose } = useWorkspace(
    workspaces,
    pathname,
    prefs.workspaceId,
  );
  const folds = useFolds(prefs.closed);
  const openTasks = useOpenTaskCount(selected?.id, pathname);
  const chat = useUnreadMessages(selected?.id, account.id, pathname);
  useAppBadge(unread, chat);
  const { area, modes, back } = useAreas({
    account,
    workspaces,
    selected,
    pathname,
  });
  const isInstance = area === "instance";
  const quickSearch = useQuickSearch(pathname, isInstance);
  const frame = settingsFrame(pathname, workspaces);
  const areas = frame?.workspaceId
    ? { ...frame, workspaceId: frame.workspaceId }
    : null;
  // Loading an inspected object again would be noted as if somebody had opened it.
  const isInspected = isInspectionPath(pathname);
  usePlaceChanges(
    selected?.id,
    pathname,
    frame !== null || isInstance || isInspected,
  );
  const {
    width,
    setWidth,
    collapsed,
    toggle,
    nav,
    collapseButton,
    expandButton,
  } = useSidebar(prefs);
  const shared = {
    workspaces,
    deleted,
    selected,
    account,
    pathname,
    counts: { unread, openTasks, chat },
    onChoose: (id: string) => {
      choose(id);
      // An address of another workspace would take the choice back.
      router.push(workspaceHome(workspaces.find((one) => one.id === id)!));
    },
  };
  const collapse = (
    <Button
      ref={collapseButton}
      look="quiet"
      icon="panelLeft"
      label="Seitenleiste einklappen"
      data-tip="Seitenleiste einklappen (Strg+B)"
      aria-keyshortcuts="Control+B Meta+B"
      onClick={toggle}
    />
  );
  const instance = {
    account,
    pathname,
    // Whoever has no workspace gets to the notifications from here alone.
    unread: modes ? undefined : unread,
  };
  // Beside the folded sidebar there is room for one button or two.
  const beside = modes
    ? "md:ml-2 md:pl-20 md:[--content-left:5rem]"
    : "md:ml-2 md:pl-12 md:[--content-left:3rem]";
  return (
    <OwnPlacesProvider workspaces={workspaces}>
      <SymbolFrame symbols={symbols} workspaceId={selected?.id}>
        <div
          className={`flex min-h-dvh flex-col md:flex-row ${isInstance ? "md:bg-(--instance-ground)" : "md:bg-ground"}`}
        >
          <a
            href={`#${CONTENT_ID}`}
            className="bg-surface text-fg border-control rounded-control min-h-target fixed -top-40 left-2 z-20 inline-flex items-center border px-4 underline focus:top-[calc(env(safe-area-inset-top)+0.5rem)]"
          >
            Zum Inhalt springen
          </a>
          <nav
            ref={nav}
            data-app-nav
            data-instance={isInstance || undefined}
            aria-label="Hauptnavigation"
            style={{ "--sidebar": `${width / 16}rem` } as React.CSSProperties}
            className={`border-line md:bg-ground sticky bottom-0 z-10 order-last border-t pr-[env(safe-area-inset-right)] pb-[env(safe-area-inset-bottom)] pl-[env(safe-area-inset-left)] md:top-0 md:order-none md:h-dvh md:w-(--sidebar) md:max-w-[50vw] md:shrink-0 md:flex-col md:border-t-0 md:pt-[env(safe-area-inset-top)] md:pr-0 ${isInstance ? "bg-ground" : "bg-bg"} ${collapsed ? "md:hidden" : "md:flex"}`}
          >
            <div
              role="group"
              aria-label="Seitenleiste"
              className="hidden min-h-0 flex-1 flex-col md:flex"
            >
              {modes && <ModeSwitch modes={modes} />}
              {areas ? (
                <WorkspaceSidebar
                  frame={areas}
                  back={back}
                  account={account}
                  pathname={pathname}
                  collapse={collapse}
                />
              ) : frame ? (
                <SettingsSidebar
                  frame={frame}
                  pathname={pathname}
                  back={back}
                  collapse={collapse}
                />
              ) : isInstance ? (
                <InstanceSidebar
                  {...instance}
                  address={address}
                  collapse={collapse}
                />
              ) : (
                <Sidebar
                  {...shared}
                  {...folds}
                  collapse={collapse}
                  onSearch={quickSearch.open}
                />
              )}
            </div>
            {isInstance ? (
              <InstanceBar {...instance} modes={modes} />
            ) : areas && selected && administrationStart(selected) ? (
              <AreaBar
                groups={areas.groups}
                account={account}
                pathname={pathname}
                modes={modes}
              />
            ) : (
              <PhoneBar {...shared} modes={modes} />
            )}
            <SidebarGrip
              width={width}
              onResize={setWidth}
              onDone={(done) => remember(SIDEBAR_WIDTH_COOKIE, String(done))}
            />
          </nav>
          {collapsed && (
            <div className="fixed top-[calc(env(safe-area-inset-top)+1rem)] left-[calc(env(safe-area-inset-left)+0.75rem)] z-10 hidden gap-1 md:flex">
              <Button
                ref={expandButton}
                look="quiet"
                icon="panelLeft"
                label="Seitenleiste ausklappen"
                data-tip="Seitenleiste ausklappen (Strg+B)"
                aria-keyshortcuts="Control+B Meta+B"
                onClick={toggle}
              />
              {modes && <ModeButton modes={modes} />}
            </div>
          )}
          <div
            id={CONTENT_ID}
            tabIndex={-1}
            className={`bg-bg md:rounded-content min-w-0 flex-1 pt-[env(safe-area-inset-top)] pr-[env(safe-area-inset-right)] pl-[env(safe-area-inset-left)] md:my-2 md:mr-2 md:border ${isInstance ? "md:border-(--instance-border)" : "md:border-line"} ${collapsed ? beside : "md:pl-0"}`}
          >
            {isInstance && !frame && <InstanceStrip address={address} />}
            {areas && (
              <WorkspaceStrip frame={areas} back={back} isFolded={collapsed} />
            )}
            {frame && !areas && (
              <SettingsTabs frame={frame} pathname={pathname} back={back} />
            )}
            {children}
          </div>
          {quickSearch.Dialog && (
            <quickSearch.Dialog
              projectId={projectOfPath(pathname)}
              withWorkspace={workspaces.length > 1}
              onClose={quickSearch.close}
            />
          )}
          <UndoHost />
          <EdgeBack />
        </div>
      </SymbolFrame>
    </OwnPlacesProvider>
  );
}
