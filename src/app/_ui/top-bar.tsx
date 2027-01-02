"use client";

import { useTranslations } from "next-intl";
import Link from "next/link";
import { useRouter } from "next/navigation";
import type { ReactNode } from "react";
import {
  ADMIN_PATH,
  NOTIFICATIONS_PATH,
  workspaceMembersPath,
  workspaceProjectsPath,
} from "@/lib/auth/routes";
import { AccountMenu, type NavAccount } from "./account-menu";
import { seekAreaPage } from "./area-return";
import { buttonClass } from "./button";
import { COPY, copyLink } from "./copy-link";
import type { DeletedPlace } from "./deleted-workspaces";
import { Icon } from "./icons";
import { Logo } from "./logo";
import { Menu } from "./menu";
import {
  currentEntry,
  currentPlace,
  navAreas,
  type NavWorkspace,
} from "./nav-entries";
import { useNavTitles, useSettingsTitle } from "./nav-titles";
import { useRestoreWorkspace } from "./restore-workspace";
import { administrationStart, readableAreas } from "./settings-nav";
import { SymbolTile } from "./symbol";
import { SYMBOL, useSymbolWindow } from "./symbol-window";
import { offerUndo } from "./undo";
import { UnreadText, unreadNumber } from "./unread";
import { useFittingCount } from "./use-fitting-count";

const RESTORE = "restore:";

function WorkspaceSwitcher({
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
  const openSymbol = useSymbolWindow();
  const t = useTranslations("frame");
  const own = t("thisWorkspace");
  return (
    <Menu
      label={t("switchWorkspace")}
      look="quiet"
      className="text-fg! min-w-0 justify-start! px-2! text-left text-sm font-semibold"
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
          group: t("deleted"),
          separated: at === 0,
          label: (
            <span className="flex flex-wrap items-center gap-x-2">
              <span className="flex min-w-0 flex-1 flex-col">
                <span className="wrap-anywhere">{name}</span>
                <span className="text-muted text-xs">
                  {t(`remaining.${left.unit}`, { count: left.count })}
                </span>
              </span>
              <span className="text-accent">{t("restore")}</span>
            </span>
          ),
        })),
        ...(selected
          ? [
              ...(selected.canRename ? [{ ...SYMBOL, group: own }] : []),
              ...(selected.canManageMembers
                ? [
                    {
                      id: workspaceMembersPath(selected.id),
                      label: t("invitePeople"),
                      icon: "userPlus" as const,
                      group: own,
                    },
                  ]
                : []),
              { ...COPY, group: own },
            ].map((item, at) => ({ ...item, separated: at === 0 }))
          : []),
        ...(admin
          ? [
              {
                id: ADMIN_PATH,
                label: t("createWorkspace"),
                icon: "plus" as const,
                separated: true,
              },
            ]
          : []),
      ]}
      onSelect={(id) => {
        if (id.startsWith("/")) router.push(id);
        else if (id === SYMBOL.id) {
          openSymbol({
            kind: "workspace",
            id: selected!.id,
            name: selected!.name,
          });
        } else if (id === COPY.id) {
          void copyLink(workspaceProjectsPath(selected!.id)).then(
            ({ tone, text }) => offerUndo({ text, failed: tone === "error" }),
          );
        } else if (id.startsWith(RESTORE)) {
          onRestore?.(deleted.find((one) => RESTORE + one.id === id)!);
        } else onChoose(id);
      }}
    >
      <span className="min-w-0 truncate" data-tip={selected?.name}>
        {selected?.name ?? t("noWorkspace")}
      </span>
      <Icon name="chevronsUpDown" className="text-muted size-3.5" />
    </Menu>
  );
}

const AREA =
  "text-muted hover:bg-hover hover:text-fg rounded-control min-h-target flex shrink-0 items-center gap-2 border border-transparent px-3 py-[0.4375rem] text-sm font-medium whitespace-nowrap focus-visible:-outline-offset-2 aria-[current]:border-line aria-[current]:bg-bg aria-[current]:text-fg aria-[current]:font-semibold";
/** Out of sight, but still to be measured. */
const AWAY = "invisible absolute";

/** The areas; what has no room is behind "Mehr", except for the open one. */
function Areas({
  workspace,
  pathname,
  pageOf,
  initialCount,
}: {
  workspace: NavWorkspace | undefined;
  pathname: string;
  /** The page of an area that was open last, if there is one. */
  pageOf: (area: string) => string | null;
  initialCount: number | null;
}) {
  const router = useRouter();
  const t = useTranslations("frame");
  const titles = useNavTitles();
  const workspaceId = workspace?.id ?? null;
  const areas = navAreas(workspaceId).map((area) => {
    const overview = area.href(workspaceId);
    const current = currentEntry(
      area,
      workspaceId,
      pathname,
      workspace?.personalPlaces,
    );
    return {
      ...area,
      title: titles.title(area),
      current,
      overview,
      // The open one leads to its overview.
      page: (!current && pageOf(area.area)) || overview,
    };
  });
  const { ref, isShown, isComplete } = useFittingCount(
    areas.length,
    areas.findIndex(({ current }) => current),
    initialCount,
  );
  return (
    <nav
      ref={ref}
      aria-label={t("areas")}
      className="relative flex min-w-0 items-center gap-0.5 overflow-hidden"
    >
      {areas.map(({ area, title, icon, current, page, overview }, at) => (
        <Link
          key={area}
          href={page}
          // Of a page that somebody has left nothing is loaded ahead of time.
          prefetch={page === overview ? undefined : false}
          onNavigate={() => seekAreaPage(page, overview)}
          aria-current={current}
          data-drag-peek={area}
          className={`${AREA} ${isShown(at) ? "" : AWAY}`}
        >
          <Icon name={icon} />
          {title}
        </Link>
      ))}
      {/* With large text the open area alone may be too wide: it goes on below this. */}
      <span
        className={`bg-ground flex shrink-0 ${isComplete ? AWAY : "sticky right-0"}`}
      >
        <Menu
          label={t("moreAreas")}
          look="quiet"
          className="text-sm"
          items={areas
            .filter((_, at) => !isShown(at))
            .map(({ area, title, icon }) => ({ id: area, label: title, icon }))}
          onSelect={(id) => {
            const { page, overview } = areas.find(({ area }) => area === id)!;
            seekAreaPage(page, overview);
            router.push(page);
          }}
        >
          {t("more")}
          <Icon name="chevron" className="size-3" />
        </Menu>
      </span>
    </nav>
  );
}

const SQUARE = `${buttonClass("quiet", "square")} aria-[current]:bg-active aria-[current]:text-fg relative`;

/** The notifications, with the number of the unread ones. */
function Bell({ pathname, unread }: { pathname: string; unread: number }) {
  const t = useTranslations("frame.nav.notifications");
  return (
    <Link
      href={NOTIFICATIONS_PATH}
      aria-current={currentPlace(pathname, NOTIFICATIONS_PATH)}
      data-tip={t("title")}
      className={SQUARE}
    >
      <Icon name="bell" className="size-[18px]" />
      <span className="sr-only">
        {t("title")}
        <UnreadText count={unread} />
      </span>
      {unread > 0 && (
        <span
          aria-hidden="true"
          className="bg-negative text-bg outline-ground absolute top-0 left-1/2 rounded-full px-1 text-[0.625rem] leading-4 font-semibold whitespace-nowrap outline-2"
        >
          {unreadNumber(unread)}
        </span>
      )}
    </Link>
  );
}

/** To the administration, or to what can be read of it without a right to manage something. */
function Gear({
  workspace,
  isCurrent,
}: {
  workspace: NavWorkspace;
  isCurrent: boolean;
}) {
  const router = useRouter();
  const t = useTranslations("frame");
  const start = administrationStart(workspace);
  const settingsTitle = useSettingsTitle();
  return start ? (
    <Link
      href={start.href}
      aria-label={t("administration")}
      aria-current={isCurrent ? "true" : undefined}
      data-tip={t("administration")}
      className={SQUARE}
    >
      <Icon name="settings" className="size-[18px]" />
    </Link>
  ) : (
    <Menu
      label={t("viewWorkspace")}
      look="quiet"
      icon="settings"
      className={isCurrent ? "bg-active text-fg!" : ""}
      items={readableAreas(workspace).map(({ href, id, icon }) => ({
        id: href,
        label: settingsTitle(id),
        icon,
      }))}
      onSelect={(href) => router.push(href)}
    />
  );
}

/**
 * The head of the frame on a computer: the workspace, its areas, and the ways to everything else.
 * On a phone the bar at the bottom takes its place.
 */
export function TopBar({
  account,
  workspaces,
  deleted,
  selected,
  pathname,
  unread,
  home,
  isInstance,
  isAdministration,
  instance,
  hasTrouble,
  fold,
  pageOf,
  initialCount,
  onChoose,
}: {
  account: NavAccount;
  workspaces: NavWorkspace[];
  deleted: DeletedPlace[];
  selected: NavWorkspace | undefined;
  pathname: string;
  unread: number;
  /** Where the logo leads. */
  home: string;
  isInstance: boolean;
  /** Whether the areas of the workspace are shown, from its members to its export. */
  isAdministration: boolean;
  /** Where the instance was left, for its admin outside of it. */
  instance: string | undefined;
  hasTrouble: boolean;
  /** The button for the sidebar. */
  fold: ReactNode;
  pageOf: (area: string) => string | null;
  initialCount: number | null;
  onChoose: (workspaceId: string) => void;
}) {
  const restore = useRestoreWorkspace();
  const t = useTranslations("frame");
  // Nothing of a workspace concerns them, and the notifications are in the menu of the account.
  const isOperator = account.admin && workspaces.length === 0;
  return (
    <header
      data-top-bar
      data-instance={isInstance || undefined}
      className="bg-ground sticky top-0 z-30 hidden h-(--top-bar) grid-cols-[auto_minmax(0,1fr)_auto] items-center pt-[env(safe-area-inset-top)] pr-[calc(env(safe-area-inset-right)+0.5rem)] pl-[env(safe-area-inset-left)] md:grid"
    >
      {/* As wide as the sidebar below it, also while that is folded. */}
      <div className="flex w-(--sidebar) max-w-[50vw] min-w-0 items-center gap-1 pr-2 pl-3">
        <Link
          href={home}
          aria-label={t("home")}
          className="rounded-control min-h-target flex w-8 shrink-0 items-center justify-center"
        >
          <Logo />
        </Link>
        <div className="flex min-w-0 flex-1">
          {isOperator ? (
            <span className="truncate px-2 text-sm font-semibold">
              Qatlas One
            </span>
          ) : selected || deleted.length > 0 ? (
            <WorkspaceSwitcher
              workspaces={workspaces}
              deleted={deleted}
              selected={selected}
              admin={account.admin}
              onChoose={onChoose}
              onRestore={restore.ask}
            />
          ) : (
            <p className="text-muted px-2 text-sm">{t("noWorkspaceYet")}</p>
          )}
        </div>
        {fold}
      </div>
      {isOperator ? (
        <span />
      ) : (
        <Areas
          workspace={selected}
          pathname={pathname}
          pageOf={pageOf}
          initialCount={initialCount}
        />
      )}
      <div className="flex items-center gap-1 pl-3">
        {!isOperator && <Bell pathname={pathname} unread={unread} />}
        {selected && <Gear workspace={selected} isCurrent={isAdministration} />}
        <AccountMenu
          account={account}
          isCompact
          unread={isOperator ? unread : undefined}
          instance={instance}
          hasTrouble={hasTrouble}
        />
      </div>
      {restore.sheet}
    </header>
  );
}
