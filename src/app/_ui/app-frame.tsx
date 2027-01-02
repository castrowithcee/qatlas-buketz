"use client";

import { useTranslations } from "next-intl";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useEffect, useRef, useState, type ReactNode } from "react";
import {
  ACCOUNT_PATH,
  ADMIN_OVERVIEW_PATH,
  ADMIN_PATH,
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
import { areaOfPage, useAreaPages } from "./area-return";
import { Button } from "./button";
import { useUnreadMessages } from "./chat/use-unread-messages";
import { CONTENT_ID } from "./content-id";
import type { DeletedPlace } from "./deleted-workspaces";
import { EdgeBack } from "./edge-back";
import {
  AREA_COOKIE,
  lastWorkspace,
  remember,
  SIDEBAR_COLLAPSED_COOKIE,
  SIDEBAR_WIDTH_COOKIE,
  WORKSPACE_COOKIE,
  type DevicePrefs,
} from "./device-prefs";
import { InstanceBar, InstanceSidebar, InstanceStrip } from "./instance-frame";
import { useInstanceTrouble } from "./instance-trouble";
import type { Modes } from "./mode-switch";
import { navAreas, workspaceHome, type NavWorkspace } from "./nav-entries";
import { useOpenTaskCount } from "./open-tasks";
import { OwnPlacesProvider } from "./own-places";
import { PageLoading } from "./page-loading/page-loading";
import { LoadingSpot } from "./page-loading/spot";
import { PhoneBar } from "./phone-bar";
import { usePlaceChanges } from "./place-changes";
import { useQuickSearch } from "./search/use-quick-search";
import { administrationStart, settingsFrame } from "./settings-nav";
import { SettingsSidebar, SettingsTabs } from "./settings-sidebar";
import { Sidebar } from "./sidebar";
import { SidebarGrip } from "./sidebar-grip";
import { SymbolFrame } from "./symbol-frame";
import { TopBar } from "./top-bar";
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
  const button = useRef<HTMLButtonElement>(null);

  function toggle() {
    // What is in use there disappears with it.
    if (nav.current?.contains(document.activeElement)) button.current?.focus();
    remember(SIDEBAR_COLLAPSED_COOKIE, collapsed ? "0" : "1");
    setCollapsed(!collapsed);
  }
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
    button,
  };
}

/** The area whose content the sidebar lists: the open one, else the one that was open last. */
function useArea(
  workspace: NavWorkspace | undefined,
  pathname: string,
  stored: string | null,
) {
  const [last, setLast] = useState(stored);
  const areas = navAreas(workspace?.id ?? null);
  const open = areaOfPage(pathname, workspace);
  if (open && open.area !== last) setLast(open.area);
  const shown = open ?? areas.find(({ area }) => area === last) ?? areas[0]!;
  useEffect(() => remember(AREA_COOKIE, shown.area), [shown.area]);
  return shown;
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
  const t = useTranslations("frame");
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
    address,
    home,
    back: {
      href:
        admin && opened === null && last.area === "instance"
          ? instancePage
          : appPage,
      title: t(area === "instance" ? "backToInstance" : "backToApp"),
    },
  };
}

/**
 * The frame of the signed-in pages: a floating bar at the bottom on small screens, from `md` on a bar
 * at the top with the areas of the chosen workspace and a sidebar with the content of one of them.
 * Settings pages and the administration of the instance have their own navigation in its place. Not
 * an access barrier.
 */
export function AppFrame({
  workspaces,
  account,
  prefs,
  symbols,
  deleted = [],
  address: instanceAddress = "",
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
  const t = useTranslations("frame");
  const unread = useUnreadCount(pathname);
  const { selected, choose } = useWorkspace(
    workspaces,
    pathname,
    prefs.workspaceId,
  );
  const shownArea = useArea(selected, pathname, prefs.area);
  const openTasks = useOpenTaskCount(selected?.id, pathname);
  const chat = useUnreadMessages(selected?.id, account.id, pathname);
  useAppBadge(unread, chat);
  const { area, modes, address, home, back } = useAreas({
    account,
    workspaces,
    selected,
    pathname,
  });
  const pageOf = useAreaPages({
    accountId: account.id,
    workspace: selected,
    address,
  });
  const isInstance = area === "instance";
  const quickSearch = useQuickSearch(pathname, isInstance);
  const frame = settingsFrame(pathname, workspaces);
  const areas =
    frame?.workspaceId && frame.title !== undefined
      ? { ...frame, workspaceId: frame.workspaceId, title: frame.title }
      : null;
  // Loading an inspected object again would be noted as if somebody had opened it.
  const isInspected = isInspectionPath(pathname);
  usePlaceChanges(
    selected?.id,
    pathname,
    frame !== null || isInstance || isInspected,
  );
  const { width, setWidth, collapsed, toggle, nav, button } = useSidebar(prefs);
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
  const foldLabel = t(collapsed ? "expandSidebar" : "collapseSidebar");
  const instance = {
    account,
    pathname,
    // Whoever has no workspace gets to the notifications from here alone.
    unread: modes ? undefined : unread,
  };
  return (
    <OwnPlacesProvider workspaces={workspaces}>
      <SymbolFrame symbols={symbols} workspaceId={selected?.id}>
        <div
          style={{ "--sidebar": `${width / 16}rem` } as React.CSSProperties}
          className={`flex min-h-dvh flex-col ${isInstance ? "md:bg-(--instance-ground)" : "md:bg-ground"}`}
        >
          <a
            href={`#${CONTENT_ID}`}
            className="bg-surface text-fg border-control rounded-control min-h-target fixed -top-40 left-2 z-40 inline-flex items-center border px-4 underline focus:top-[calc(env(safe-area-inset-top)+0.5rem)]"
          >
            {t("skipToContent")}
          </a>
          <TopBar
            {...shared}
            unread={unread}
            home={home}
            isInstance={isInstance}
            isAdministration={areas !== null}
            instance={modes && !isInstance ? modes.pages.instance : undefined}
            hasTrouble={modes?.hasTrouble ?? false}
            pageOf={pageOf}
            initialCount={prefs.areasShown}
            fold={
              <Button
                ref={button}
                look="quiet"
                icon="panelLeft"
                label={foldLabel}
                data-tip={t("foldTip", { label: foldLabel })}
                aria-keyshortcuts="Control+B Meta+B"
                onClick={toggle}
              />
            }
          />
          <div className="flex flex-1 flex-col md:flex-row">
            <nav
              ref={nav}
              data-app-nav
              data-instance={isInstance || undefined}
              aria-label={t("mainNav")}
              className={`border-line md:bg-ground z-10 order-last max-md:fixed max-md:right-[max(0.75rem,env(safe-area-inset-right))] max-md:bottom-[calc(env(safe-area-inset-bottom)+0.625rem)] max-md:left-[max(0.75rem,env(safe-area-inset-left))] max-md:z-20 md:sticky md:top-(--top-bar) md:bottom-0 md:order-none md:h-[calc(100dvh-var(--top-bar))] md:w-(--sidebar) md:max-w-[50vw] md:shrink-0 md:flex-col md:pb-[env(safe-area-inset-bottom)] md:pl-[env(safe-area-inset-left)] ${collapsed ? "md:hidden" : "md:flex"}`}
            >
              <div
                role="group"
                aria-label={t("sidebar")}
                className="hidden min-h-0 flex-1 flex-col md:flex"
              >
                {areas ? (
                  <WorkspaceSidebar
                    frame={areas}
                    back={back}
                    pathname={pathname}
                  />
                ) : frame ? (
                  <SettingsSidebar
                    frame={frame}
                    pathname={pathname}
                    back={back}
                  />
                ) : isInstance ? (
                  <InstanceSidebar
                    pathname={pathname}
                    address={instanceAddress}
                    work={modes?.pages.work}
                  />
                ) : (
                  <Sidebar
                    {...shared}
                    area={shownArea}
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
            <div
              id={CONTENT_ID}
              tabIndex={-1}
              className={`bg-bg md:rounded-content min-w-0 flex-1 pt-[env(safe-area-inset-top)] pr-[env(safe-area-inset-right)] pl-[env(safe-area-inset-left)] max-md:pb-[calc(var(--phone-room)+env(safe-area-inset-bottom))] md:mr-2 md:mb-2 md:border md:pt-0 md:pl-0 ${isInstance ? "md:border-(--instance-border)" : "md:border-line"} ${collapsed ? "md:ml-2" : ""}`}
            >
              <PageLoading
                address={address}
                accountId={account.id}
                workspaceId={selected?.id}
                workspaces={workspaces}
              >
                {isInstance && !frame && (
                  <InstanceStrip address={instanceAddress} />
                )}
                {areas && (
                  <WorkspaceStrip
                    frame={areas}
                    back={back}
                    isFolded={collapsed}
                  />
                )}
                {frame && !areas && (
                  <SettingsTabs frame={frame} pathname={pathname} back={back} />
                )}
                {(frame || isInstance) && (
                  <LoadingSpot
                    level="part"
                    path={
                      areas
                        ? `/workspaces/${areas.workspaceId}`
                        : frame
                          ? ACCOUNT_PATH
                          : ADMIN_PATH
                    }
                    isBelow
                  />
                )}
                {children}
              </PageLoading>
            </div>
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
