"use client";

import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { HOME_PATH, isInspectionPath } from "@/lib/auth/routes";
import type { ShownSymbols } from "@/lib/symbols/rules";
import type { NavAccount } from "./account-menu";
import { useAppReturn } from "./app-return";
import { Button } from "./button";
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
import { workspaceHome, type NavWorkspace } from "./nav-entries";
import { useOpenTaskCount } from "./open-tasks";
import { OwnPlacesProvider } from "./own-places";
import { PhoneBar } from "./phone-bar";
import { usePlaceChanges } from "./place-changes";
import { useQuickSearch } from "./search/use-quick-search";
import { settingsFrame } from "./settings-nav";
import { SettingsSidebar, SettingsTabs } from "./settings-sidebar";
import { Sidebar } from "./sidebar";
import { SidebarGrip } from "./sidebar-grip";
import { SymbolFrame } from "./symbol-frame";
import { UndoHost } from "./undo";
import { useUnreadCount } from "./unread";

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
 * sidebar with the chosen workspace. Settings pages get their own navigation in its place.
 */
export function AppFrame({
  workspaces,
  account,
  prefs,
  symbols,
  deleted = [],
  children,
}: {
  workspaces: NavWorkspace[];
  account: NavAccount;
  prefs: DevicePrefs;
  /** Of all places that the account sees. */
  symbols: ShownSymbols;
  /** Workspaces the account can take back. */
  deleted?: DeletedPlace[];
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
  const quickSearch = useQuickSearch(pathname);
  const folds = useFolds(prefs.closed);
  const openTasks = useOpenTaskCount(selected?.id, pathname);
  const search = useSearchParams().toString();
  const frame = settingsFrame(pathname, workspaces, account);
  // Loading an inspected object again would be noted as if somebody had opened it.
  const isInspected = isInspectionPath(pathname);
  usePlaceChanges(selected?.id, pathname, frame !== null || isInspected);
  const back = useAppReturn({
    accountId: account.id,
    address: search ? `${pathname}?${search}` : pathname,
    // No way back that the link of the settings would load ahead of time.
    inSettings: frame !== null || isInspected,
    isSettings: (path) => settingsFrame(path, workspaces, account) !== null,
    // Whether somebody with shared things has a place in the workspace at all, only the start page decides.
    fallback:
      selected && !selected.hasShared ? workspaceHome(selected) : HOME_PATH,
  });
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
    counts: { unread, openTasks },
    onChoose: (id: string) => {
      choose(id);
      // An address of another workspace would take the choice back.
      router.push(workspaceHome(workspaces.find((one) => one.id === id)!));
    },
  };
  return (
    <OwnPlacesProvider workspaces={workspaces}>
      <SymbolFrame symbols={symbols} workspaceId={selected?.id}>
        <div className="md:bg-ground flex min-h-dvh flex-col md:flex-row">
          <a
            href={`#${CONTENT_ID}`}
            className="bg-surface text-fg border-control rounded-control min-h-target fixed -top-40 left-2 z-20 inline-flex items-center border px-4 underline focus:top-[calc(env(safe-area-inset-top)+0.5rem)]"
          >
            Zum Inhalt springen
          </a>
          <nav
            ref={nav}
            data-app-nav
            aria-label="Hauptnavigation"
            style={{ "--sidebar": `${width / 16}rem` } as React.CSSProperties}
            className={`border-line bg-bg md:bg-ground sticky bottom-0 z-10 order-last border-t pr-[env(safe-area-inset-right)] pb-[env(safe-area-inset-bottom)] pl-[env(safe-area-inset-left)] md:top-0 md:order-none md:h-dvh md:w-(--sidebar) md:max-w-[50vw] md:shrink-0 md:flex-col md:border-t-0 md:pt-[env(safe-area-inset-top)] md:pr-0 ${collapsed ? "md:hidden" : "md:flex"}`}
          >
            {frame ? (
              <SettingsSidebar
                frame={frame}
                pathname={pathname}
                back={back}
                collapseRef={collapseButton}
                onCollapse={toggle}
              />
            ) : (
              <Sidebar
                {...shared}
                {...folds}
                collapseRef={collapseButton}
                onCollapse={toggle}
                onSearch={quickSearch.open}
              />
            )}
            <PhoneBar {...shared} />
            <SidebarGrip
              width={width}
              onResize={setWidth}
              onDone={(done) => remember(SIDEBAR_WIDTH_COOKIE, String(done))}
            />
          </nav>
          {collapsed && (
            <div className="fixed top-[calc(env(safe-area-inset-top)+1rem)] left-[calc(env(safe-area-inset-left)+0.75rem)] z-10 hidden md:block">
              <Button
                ref={expandButton}
                look="quiet"
                icon="panelLeft"
                label="Seitenleiste ausklappen"
                title="Seitenleiste ausklappen (Strg+B)"
                aria-keyshortcuts="Control+B Meta+B"
                onClick={toggle}
              />
            </div>
          )}
          <div
            id={CONTENT_ID}
            tabIndex={-1}
            className={`bg-bg md:border-line md:rounded-content min-w-0 flex-1 pt-[env(safe-area-inset-top)] pr-[env(safe-area-inset-right)] pl-[env(safe-area-inset-left)] md:my-2 md:mr-2 md:border ${collapsed ? "md:ml-2 md:pl-12 md:[--content-left:3rem]" : "md:pl-0"}`}
          >
            {frame && (
              <SettingsTabs frame={frame} pathname={pathname} back={back} />
            )}
            {children}
          </div>
          {quickSearch.Dialog && (
            <quickSearch.Dialog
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
