"use client";

import { useTranslations } from "next-intl";
import Link from "next/link";
import { useState, useSyncExternalStore, type ComponentType } from "react";
import { AddBoardSheet, AddFolderSheet, type AddSheetProps } from "./area-add";
import { BoardLinks, FolderLinks } from "./area-links";
import { useDragPeek } from "./drag";
import { CountBadge, CountText } from "./nav-count";
import {
  currentEntry,
  navAreas,
  navEntries,
  type NavArea,
  type NavCounts,
  type NavEntry,
  type NavWorkspace,
} from "./nav-entries";
import { useNavTitles } from "./nav-titles";
import { BaseLinks, ProjectLinks, TeamspaceLinks } from "./nav-places";
import { Icon } from "./icons";
import {
  AddPlace,
  useRowActions,
  type Kind,
  type RowActions,
} from "./sidebar-actions";

const ROW =
  "hover:bg-hover aria-[current]:bg-active rounded-control min-h-target relative flex w-full items-center gap-2 px-2 py-1 text-sm aria-[current]:font-semibold";

type ListProps = {
  workspace: NavWorkspace;
  pathname: string;
  rows: RowActions;
  /** Opens the sheet of "+", missing for who may not add. */
  onAdd: (() => void) | undefined;
};

const takesContent = (places: { canEdit: boolean }[]) =>
  places.some(({ canEdit }) => canEdit);

/** What the sidebar lists for an area, and what "+" adds to it: a new place, or what a sheet asks for. */
const LISTS: Record<
  string,
  {
    List: ComponentType<ListProps>;
    add: {
      label: "project" | "teamspace" | "base" | "board" | "folder";
      isAllowed: (workspace: NavWorkspace) => boolean;
    } & ({ kind: Kind } | { Sheet: ComponentType<AddSheetProps> });
  }
> = {
  projects: {
    List: ProjectLinks,
    add: {
      kind: "project",
      label: "project",
      isAllowed: ({ canCreate }) => canCreate,
    },
  },
  knowledge: {
    List: TeamspaceLinks,
    add: {
      kind: "teamspace",
      label: "teamspace",
      isAllowed: ({ canCreateTeamspace }) => canCreateTeamspace,
    },
  },
  bases: {
    List: BaseLinks,
    add: {
      kind: "base",
      label: "base",
      isAllowed: ({ canCreateBase }) => canCreateBase,
    },
  },
  boards: {
    List: BoardLinks,
    add: {
      Sheet: AddBoardSheet,
      label: "board",
      // The own personal area takes content, too.
      isAllowed: ({ projects, teamspaces, ownPlaces }) =>
        takesContent(projects) ||
        takesContent(teamspaces) ||
        !!ownPlaces?.length,
    },
  },
  files: {
    List: FolderLinks,
    add: {
      Sheet: AddFolderSheet,
      label: "folder",
      isAllowed: ({ projects, teamspaces, bases, ownPlaces }) =>
        takesContent(projects) ||
        takesContent(teamspaces) ||
        takesContent(bases) ||
        !!ownPlaces?.length,
    },
  },
};

/** The content of an area, below the way to its overview. */
function AreaList({
  area,
  workspace,
  isHidden,
  pathname,
  rows,
}: {
  area: NavArea;
  workspace: NavWorkspace | undefined;
  /** Still there while a drag shows another one: what is dragged may come from it. */
  isHidden: boolean;
  pathname: string;
  rows: RowActions;
}) {
  const { List, add } = LISTS[area.area] ?? {};
  const t = useTranslations("frame.add");
  const titles = useNavTitles();
  const workspaceId = workspace?.id ?? null;
  const [isAdding, setAdding] = useState(false);
  const onAdd =
    workspace && add?.isAllowed(workspace)
      ? "kind" in add
        ? () => void rows.create(add.kind)
        : () => setAdding(true)
      : undefined;
  return (
    <div hidden={isHidden}>
      <div className="group hover:bg-hover has-[[aria-current=page]]:bg-active rounded-control flex items-center">
        <Link
          href={area.href(workspaceId)}
          aria-current={currentEntry(
            area,
            workspaceId,
            pathname,
            workspace?.personalPlaces,
          )}
          className="min-h-target flex min-w-0 flex-1 items-center px-2 py-1 text-sm font-semibold"
        >
          <span className="min-w-0 truncate">{titles.title(area)}</span>
        </Link>
        {onAdd && <AddPlace label={t(add!.label)} onClick={onAdd} />}
      </div>
      {workspace && List && (
        // Another workspace starts with an empty filter.
        <List
          key={workspace.id}
          workspace={workspace}
          pathname={pathname}
          rows={rows}
          onAdd={onAdd}
        />
      )}
      {workspace && isAdding && add && "Sheet" in add && (
        <add.Sheet
          workspaceId={workspace.id}
          onClose={() => setAdding(false)}
        />
      )}
    </div>
  );
}

const never = () => () => {};

/** Only after hydration: the server does not know the keyboard, and without a script no key works. */
function SearchKey() {
  const t = useTranslations("frame");
  const key = useSyncExternalStore(
    never,
    () => (/Mac|iPhone|iPad/.test(navigator.platform) ? "⌘ K" : t("searchKey")),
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
  const titles = useNavTitles();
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
        {titles.title(entry)}
        <CountText of={entry} counts={counts} />
      </span>
      <CountBadge of={entry} counts={counts} />
      {entry.quickSearch && <SearchKey />}
    </Link>
  );
}

/** Beside a page of working: what is always there, and between it the content of the chosen area. */
export function Sidebar({
  selected,
  pathname,
  counts,
  area,
  onSearch,
}: {
  selected: NavWorkspace | undefined;
  pathname: string;
  counts: NavCounts;
  /** The chosen one, which stays while somebody is outside of all areas. */
  area: NavArea;
  onSearch: () => void;
}) {
  const rows = useRowActions(selected, pathname);
  const peeked = useDragPeek();
  const other = navAreas(selected?.id ?? null).find(
    (one) => one.area === peeked && one.area !== area.area,
  );
  const links = (section: NavEntry["section"]) =>
    navEntries(selected?.id ?? null, selected?.hasPersonal)
      .filter((entry) => entry.section === section && !entry.isInHead)
      .map((entry) => (
        <EntryLink
          key={entry.id}
          entry={entry}
          workspaceId={selected?.id ?? null}
          personalPlaces={selected?.personalPlaces}
          pathname={pathname}
          counts={counts}
          onSearch={onSearch}
        />
      ));
  return (
    <>
      <div className="flex flex-col gap-0.5 p-2 pt-0.5">{links("top")}</div>
      {/* Above the rows, which come and go with every reload. */}
      {rows.messages}
      <div className="border-line mx-2 flex min-h-0 flex-1 flex-col overflow-y-auto border-t py-2">
        {[area, ...(other ? [other] : [])].map((one) => (
          <AreaList
            key={one.area}
            area={one}
            workspace={selected}
            isHidden={!!other && one === area}
            pathname={pathname}
            rows={rows}
          />
        ))}
      </div>
      <div className="border-line flex flex-col gap-0.5 border-t p-2">
        {links("foot")}
      </div>
    </>
  );
}
