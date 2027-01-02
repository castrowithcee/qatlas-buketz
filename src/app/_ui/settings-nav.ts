import type Texts from "@/i18n/messages/de/frame.json";
import {
  ACCOUNT_PATH,
  ACCOUNT_SECURITY_PATH,
  ADMIN_ACCOUNTS_PATH,
  ADMIN_LOG_PATH,
  ADMIN_OVERVIEW_PATH,
  ADMIN_PATH,
  ADMIN_SCAN_PATH,
  ADMIN_SETTINGS_PATH,
  ADMIN_SIGN_IN_PATH,
  ADMIN_STORAGE_PATH,
  ACCOUNT_CALENDAR_PATH,
  API_TOKENS_PATH,
  APPEARANCE_PATH,
  personalAreasPath,
  workspaceAgentsPath,
  TOTP_SETUP_PATH,
  workspaceBotsPath,
  workspaceCatalogsPath,
  workspaceExportPath,
  workspaceFieldsPath,
  workspaceGroupsPath,
  workspaceInstructionsPath,
  workspaceLogPath,
  workspaceMembersPath,
  workspaceAccessPath,
  workspacePublicSharesPath,
  workspaceRolesPath,
  workspaceSettingsPath,
  workspaceTemplatesPath,
  workspaceUsagePath,
} from "@/lib/auth/routes";
import type { IconName } from "./icons";
import { within, type NavWorkspace } from "./nav-entries";

/*
 * The navigation of the settings frames and of the instance, one list per frame. An area appears only with the right
 * its page checks. It is not an access barrier, every page checks for itself.
 */

export type SettingsEntry = {
  /** Under which its title stands in the texts of the frame. */
  id: keyof (typeof Texts)["settingsNav"];
  href: string;
  icon: IconName;
  /** In a frame with a bar on a phone: it has a place there. */
  isInBar?: true | "last";
  /** Another address of the area, for one with several pages. */
  alsoAt?: string;
  /** The account may read the area, but not manage it. */
  isReadOnly?: true;
  /** Somebody who only reads the area may still change what is its own there. */
  hasOwn?: true;
};

export type SettingsGroup = {
  title?: keyof (typeof Texts)["settingsGroups"];
  entries: readonly SettingsEntry[];
};

export type SettingsFrame = {
  /** Heading of the list: the name of the workspace, missing for the own account. */
  title?: string;
  /** Of the workspace, for its symbol. */
  workspaceId?: string;
  groups: readonly SettingsGroup[];
  /** Whether the account may only read the shown area. */
  isReadOnly: boolean;
};

export const entriesOf = (groups: readonly SettingsGroup[]) =>
  groups.flatMap(({ entries }) => entries);

/** The areas of a workspace: those the account may manage, and those that every member may read. */
export function workspaceGroups({
  id,
  canManageMembers,
  canManageGroups,
  canManageRoles,
  canManageSettings,
  canManageCatalogs,
  canRename,
  canInspect,
  canViewUsage,
  canViewAudit,
  seesTemplates,
}: NavWorkspace): SettingsGroup[] {
  const managed = (
    isAllowed: boolean | undefined,
    entry: SettingsEntry,
  ): SettingsEntry[] => (isAllowed ? [entry] : []);
  const readable = (
    canManage: boolean | undefined,
    entry: SettingsEntry,
  ): SettingsEntry => (canManage ? entry : { ...entry, isReadOnly: true });

  const overview = [
    ...managed(canViewUsage, {
      id: "overview",
      href: workspaceUsagePath(id),
      icon: "dashboard",
      isInBar: true,
    }),
    ...managed(canViewAudit, {
      id: "log",
      href: workspaceLogPath(id),
      icon: "log",
      isInBar: "last",
    }),
  ];
  const people = [
    ...managed(canManageMembers, {
      id: "members",
      href: workspaceMembersPath(id),
      icon: "account",
      isInBar: true,
    }),
    readable(canManageGroups, {
      id: "groups",
      href: workspaceGroupsPath(id),
      icon: "users",
    }),
    ...managed(canManageRoles, {
      id: "roles",
      href: workspaceRolesPath(id),
      icon: "shield",
    }),
    ...managed(canManageMembers, {
      id: "access",
      href: workspaceAccessPath(id),
      icon: "key",
      isInBar: true,
    }),
    ...managed(canManageMembers, {
      id: "agents",
      href: workspaceAgentsPath(id),
      icon: "agent",
    }),
    // The right of owners alone, like renaming.
    ...managed(canRename, {
      id: "publicShares",
      href: workspacePublicSharesPath(id),
      icon: "globe",
    }),
    // canRename: what makes an owner, who sets the rules.
    ...managed(canRename || canInspect, {
      id: "personalAreas",
      href: personalAreasPath(id),
      icon: "lock",
    }),
  ];
  const settings = [
    ...managed(canManageSettings, {
      id: "general",
      href: workspaceSettingsPath(id),
      icon: "settings",
    }),
    readable(canManageCatalogs, {
      id: "fieldsCatalogs",
      href: workspaceFieldsPath(id),
      alsoAt: workspaceCatalogsPath(id),
      icon: "columns",
    }),
    readable(canManageSettings, {
      id: "instructions",
      href: workspaceInstructionsPath(id),
      icon: "comment",
    }),
    // Everybody but a guest changes its own templates there.
    ...managed(seesTemplates, {
      id: "templates",
      href: workspaceTemplatesPath(id),
      icon: "template",
      ...(!canManageSettings && { isReadOnly: true, hasOwn: true }),
    }),
    ...managed(canManageSettings, {
      id: "bots",
      href: workspaceBotsPath(id),
      icon: "shieldCheck",
    }),
  ];
  // Everybody has the export, so on its own it is nothing that somebody manages.
  const canManageAny = [...overview, ...people, ...settings].some(
    ({ isReadOnly }) => !isReadOnly,
  );
  const exported = readable(canManageAny, {
    id: "export",
    href: workspaceExportPath(id),
    icon: "download",
  });
  return [
    { entries: overview },
    { title: "peopleAccess" as const, entries: people },
    { title: "settings" as const, entries: [...settings, exported] },
  ].filter(({ entries }) => entries.length > 0);
}

/** Where the administration of the workspace begins; undefined for an account without a right to it. */
export const administrationStart = (workspace: NavWorkspace) =>
  entriesOf(workspaceGroups(workspace)).find(({ isReadOnly }) => !isReadOnly);

/** The areas that the account may only read. */
export const readableAreas = (workspace: NavWorkspace) =>
  entriesOf(workspaceGroups(workspace)).filter(({ isReadOnly }) => isReadOnly);

/** What the frame of the instance leads to, in groups. */
export const INSTANCE_GROUPS: readonly (readonly SettingsEntry[])[] = [
  [
    {
      id: "overview",
      href: ADMIN_OVERVIEW_PATH,
      icon: "dashboard",
      isInBar: true,
    },
  ],
  [
    { id: "workspaces", href: ADMIN_PATH, icon: "building" },
    {
      id: "accounts",
      href: ADMIN_ACCOUNTS_PATH,
      icon: "users",
      isInBar: true,
    },
    { id: "storage", href: ADMIN_STORAGE_PATH, icon: "hardDrive" },
  ],
  [
    { id: "log", href: ADMIN_LOG_PATH, icon: "log", isInBar: true },
    {
      id: "signInProtection",
      href: ADMIN_SIGN_IN_PATH,
      icon: "shieldCheck",
    },
    { id: "virusScan", href: ADMIN_SCAN_PATH, icon: "bug" },
  ],
  [{ id: "settings", href: ADMIN_SETTINGS_PATH, icon: "settings" }],
];

const ACCOUNT: SettingsEntry[] = [
  { id: "profile", href: ACCOUNT_PATH, icon: "account" },
  { id: "security", href: ACCOUNT_SECURITY_PATH, icon: "shield" },
  { id: "agentsTokens", href: API_TOKENS_PATH, icon: "agent" },
  { id: "calendar", href: ACCOUNT_CALENDAR_PATH, icon: "calendar" },
  { id: "appearance", href: APPEARANCE_PATH, icon: "palette" },
];

/** The setup of the second factor keeps its address, but belongs to the security area. */
export const settingsAddress = (pathname: string) =>
  pathname === TOTP_SETUP_PATH
    ? `${ACCOUNT_SECURITY_PATH}/zwei-faktor`
    : pathname;

/** The settings frame an address belongs to; null for a page of the app and of the instance. */
export function settingsFrame(
  pathname: string,
  workspaces: NavWorkspace[],
): SettingsFrame | null {
  if (within(pathname, ACCOUNT_PATH)) {
    return {
      groups: [{ entries: ACCOUNT }],
      isReadOnly: false,
    };
  }
  for (const workspace of workspaces) {
    const groups = workspaceGroups(workspace);
    const current = currentSetting(entriesOf(groups), pathname);
    if (current) {
      const { id, name } = workspace;
      const isReadOnly = !!current.isReadOnly && !current.hasOwn;
      return { title: name, workspaceId: id, groups, isReadOnly };
    }
  }
  return null;
}

/** The entry around the address: the one with the longest address. */
export function currentSetting(
  entries: readonly SettingsEntry[],
  pathname: string,
): SettingsEntry | undefined {
  const address = settingsAddress(pathname);
  return entries
    .filter(
      ({ href, alsoAt }) =>
        within(address, href) || (!!alsoAt && within(address, alsoAt)),
    )
    .sort((a, b) => b.href.length - a.href.length)[0];
}
