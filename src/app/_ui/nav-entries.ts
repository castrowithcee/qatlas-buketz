import {
  basePath,
  chatPath,
  filesPath,
  HOME_PATH,
  KNOWLEDGE_PATH,
  myTasksPath,
  placeBoardsPath,
  NOTIFICATIONS_PATH,
  SEARCH_PATH,
  sharedPagesPath,
  TRASH_PATH,
  workspaceBasesPath,
  projectPath,
  workspacePersonalPath,
  workspaceProjectsPath,
  workspaceTeamspacesPath,
} from "@/lib/auth/routes";
import type { IconName } from "./icons";
import type { PersonalOwner } from "./personal-text";

export type NavPlace = {
  id: string;
  name: string;
  /** What a change of name or archiving is based on. */
  version: number;
  canManage: boolean;
  /** Whether it takes content from the account. False for an archived one. */
  canEdit: boolean;
};

export type NavTable = {
  id: string;
  name: string;
  description: string;
  version: number;
};

export type NavWorkspace = {
  id: string;
  name: string;
  canManageMembers: boolean;
  canManageGroups: boolean;
  canManageRoles?: boolean;
  /** Whether the account may see usage and storage. */
  canViewUsage?: boolean;
  /** Whether the account may read the audit log. */
  canViewAudit?: boolean;
  canManageSettings: boolean;
  /** Whether the account may manage fields, catalogs and synonyms. */
  canManageCatalogs?: boolean;
  /** Whether the account may change its name and symbol. */
  canRename?: boolean;
  /** Whether the account may look into the personal areas of others. */
  canInspect?: boolean;
  /** Whether the account sees the templates of the workspace, which a guest does not. */
  seesTemplates?: boolean;
  /** Whether the account may create a project. */
  canCreate: boolean;
  canCreateTeamspace: boolean;
  projects: (NavPlace & { archived: boolean })[];
  /** Those in use, as far as the account may see them. */
  teamspaces: NavPlace[];
  canCreateBase: boolean;
  /** Whether the account may have a personal area there or is invited to one. */
  hasPersonal?: boolean;
  /** Whether single pages or apps are shared with the account there. */
  hasShared?: boolean;
  /** Ids of the projects and bases in personal areas that the account sees; `projects` leaves them out. */
  personalPlaces?: string[];
  /** Ids of the own personal area and of the projects and bases in it. */
  ownPlaces?: string[];
  /** Those in use, as far as the account may see them, the ones in personal areas last. */
  bases: (NavPlace & {
    tables: NavTable[];
    /** Whose it is, of one in a personal area alone. */
    personal?: PersonalOwner;
  })[];
};

export type NavCounts = {
  unread: number;
  /** Open tasks of the account in the chosen workspace. */
  openTasks: number;
  /** Messages in the channels of the account in the chosen workspace. */
  chat: number;
};

export type NavEntry = {
  title: string;
  /** How the title ends, all that fits into the bar of a phone. */
  short?: string;
  icon: IconName;
  /** Of the chosen workspace; null for an account without one. */
  href: (workspaceId: string | null) => string;
  /** Whether an address other than `href` belongs to the entry. */
  owns: (pathname: string) => boolean;
  /** Where it stands in the sidebar; an area has its place in the head of the frame instead. */
  section?: "top" | "foot";
  /** An area, under the name that is remembered for it. While it is chosen, the sidebar lists its content. */
  area?: string;
  /** On a computer it is a button in the head of the frame, not a line of the sidebar. */
  isInHead?: true;
  /** Place in the bar of a phone, ascending; without it the entry is in "Mehr". */
  bar?: number;
  count?: keyof NavCounts;
  /** Without a workspace there is nothing to show. */
  needsWorkspace?: boolean;
  /** Only in a workspace where there is a personal area for the account. */
  needsPersonal?: boolean;
  /** From the sidebar it opens the quick search, which also has a key. */
  quickSearch?: true;
};

export const within = (pathname: string, href: string) =>
  pathname === href || pathname.startsWith(`${href}/`);

const TASK_PAGES = /^\/workspaces\/[^/]+\/aufgaben(\/|$)/;
const CHAT_PAGES = /^\/workspaces\/[^/]+\/chat(\/|$)/;
const PROJECT_PAGES = /^\/workspaces\/[^/]+\/projekte(\/|$)/;
const KNOWLEDGE_PAGES = /^\/workspaces\/[^/]+\/(wissen|geteilt)(\/|$)/;
const FILE_PAGES = /^\/workspaces\/[^/]+\/dateien(\/|$)/;
const PERSONAL_PAGES = /^\/workspaces\/[^/]+\/persoenlich(\/|$)/;
const BASE_PAGES = /^\/workspaces\/[^/]+\/bases(\/|$)/;
const BOARD_PAGES = /^\/workspaces\/[^/]+\/boards(\/|$)/;

/** Where a workspace begins: with its projects, for who has only shared pages and apps there with those. */
export const workspaceHome = ({
  id,
  projects,
  teamspaces,
  bases,
  hasShared,
}: Pick<
  NavWorkspace,
  "id" | "projects" | "teamspaces" | "bases" | "hasShared"
>) =>
  hasShared && projects.length + teamspaces.length + bases.length === 0
    ? sharedPagesPath(id)
    : workspaceProjectsPath(id);

/** In the order of the sidebar, and the areas in that of the head of the frame. */
const NAV_ENTRIES: readonly NavEntry[] = [
  {
    title: "Suchen",
    icon: "search",
    href: () => SEARCH_PATH,
    owns: (pathname) => within(pathname, SEARCH_PATH),
    section: "top",
    quickSearch: true,
  },
  {
    title: "Hinweise",
    icon: "bell",
    href: () => NOTIFICATIONS_PATH,
    owns: (pathname) => within(pathname, NOTIFICATIONS_PATH),
    section: "top",
    isInHead: true,
    count: "unread",
  },
  {
    title: "Meine Aufgaben",
    short: "Aufgaben",
    icon: "taskDone",
    href: (id) => (id ? myTasksPath(id) : HOME_PATH),
    owns: (pathname) => TASK_PAGES.test(pathname),
    section: "top",
    bar: 1,
    count: "openTasks",
    needsWorkspace: true,
  },
  {
    title: "Chat",
    icon: "chat",
    href: (id) => (id ? chatPath(id) : HOME_PATH),
    owns: (pathname) => CHAT_PAGES.test(pathname),
    section: "top",
    bar: 4,
    count: "chat",
    needsWorkspace: true,
  },
  {
    title: "Projekte",
    icon: "projects",
    href: (id) => (id ? workspaceProjectsPath(id) : HOME_PATH),
    owns: (pathname) => pathname === HOME_PATH || PROJECT_PAGES.test(pathname),
    area: "projects",
    bar: 2,
  },
  {
    title: "Wissen",
    icon: "knowledge",
    href: (id) => (id ? workspaceTeamspacesPath(id) : KNOWLEDGE_PATH),
    owns: (pathname) =>
      within(pathname, KNOWLEDGE_PATH) || KNOWLEDGE_PAGES.test(pathname),
    area: "knowledge",
    bar: 3,
  },
  {
    title: "Bases",
    icon: "database",
    href: (id) => (id ? workspaceBasesPath(id) : HOME_PATH),
    owns: (pathname) => BASE_PAGES.test(pathname),
    area: "bases",
    needsWorkspace: true,
  },
  {
    title: "Boards",
    icon: "layers",
    href: (id) => (id ? placeBoardsPath(id, null) : HOME_PATH),
    owns: (pathname) => BOARD_PAGES.test(pathname),
    area: "boards",
    needsWorkspace: true,
  },
  {
    title: "Dateien",
    icon: "files",
    href: (id) => (id ? filesPath(id, null) : HOME_PATH),
    owns: (pathname) => FILE_PAGES.test(pathname),
    area: "files",
    needsWorkspace: true,
  },
  {
    title: "Persönlicher Bereich",
    icon: "lock",
    href: (id) => (id ? workspacePersonalPath(id) : HOME_PATH),
    owns: (pathname) => PERSONAL_PAGES.test(pathname),
    section: "foot",
    needsWorkspace: true,
    needsPersonal: true,
  },
  {
    title: "Papierkorb",
    icon: "trash",
    href: () => TRASH_PATH,
    owns: (pathname) => within(pathname, TRASH_PATH),
    section: "foot",
  },
];

export const navEntries = (workspaceId: string | null, hasPersonal = false) =>
  NAV_ENTRIES.filter(
    (entry) =>
      (workspaceId || !entry.needsWorkspace) &&
      (hasPersonal || !entry.needsPersonal),
  );

export type NavArea = NavEntry & { area: string };

/** The areas of the head of the frame, in its order. */
export const navAreas = (workspaceId: string | null) =>
  navEntries(workspaceId).filter((entry): entry is NavArea => !!entry.area);

/** "page" on the address itself, "true" below it. */
export function currentPlace(pathname: string, href: string) {
  if (pathname === href) return "page";
  return within(pathname, href) ? "true" : undefined;
}

export function currentEntry(
  entry: NavEntry,
  workspaceId: string | null,
  pathname: string,
  personalPlaces: readonly string[] = [],
): "page" | "true" | undefined {
  if (pathname === entry.href(workspaceId)) return "page";
  // Its address is that of any project or base, but it belongs to the personal area.
  const inPersonalPlace =
    workspaceId !== null &&
    personalPlaces.some(
      (id) =>
        within(pathname, projectPath(workspaceId, id)) ||
        within(pathname, basePath(workspaceId, id)),
    );
  if (inPersonalPlace) return entry.needsPersonal ? "true" : undefined;
  return entry.owns(pathname) ? "true" : undefined;
}
