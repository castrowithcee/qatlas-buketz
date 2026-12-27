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
  API_TOKENS_PATH,
  APPEARANCE_PATH,
  personalAreasPath,
  TOTP_SETUP_PATH,
  workspaceBotsPath,
  workspaceCatalogsPath,
  workspaceExportPath,
  workspaceFieldsPath,
  workspaceGroupsPath,
  workspaceMembersPath,
  workspaceAccessPath,
  workspacePublicSharesPath,
  workspaceRolesPath,
  workspaceSettingsPath,
  workspaceUsagePath,
} from "@/lib/auth/routes";
import type { IconName } from "./icons";
import { within, type NavWorkspace } from "./nav-entries";

/*
 * The navigation of the settings frames and of the instance, one list per frame. An area appears only with the right
 * its page checks. It is not an access barrier, every page checks for itself.
 */

export type SettingsEntry = {
  title: string;
  href: string;
  icon: IconName;
  /** In a frame with a bar on a phone: it has a place there. */
  isInBar?: true;
};

export type SettingsFrame = {
  /** Heading of the list: the workspace or the own account. */
  title: string;
  /** Of the workspace, for its symbol. */
  workspaceId?: string;
  entries: SettingsEntry[];
};

/** Areas of a workspace that the account may manage, and last the export that every member has. */
export function workspaceSettings({
  id,
  canManageMembers,
  canManageGroups,
  canManageRoles,
  canManageSettings,
  canManageCatalogs,
  canRename,
  canInspect,
  canViewUsage,
}: NavWorkspace): SettingsEntry[] {
  const entry = (title: string, href: string, icon: IconName) => ({
    title,
    href,
    icon,
  });
  return [
    ...(canManageSettings
      ? [entry("Allgemein", workspaceSettingsPath(id), "settings")]
      : []),
    ...(canViewUsage
      ? [entry("Übersicht", workspaceUsagePath(id), "chartColumn")]
      : []),
    // The right of owners alone, like renaming.
    ...(canRename
      ? [entry("Öffentliche Freigaben", workspacePublicSharesPath(id), "globe")]
      : []),
    ...(canManageMembers
      ? [entry("Mitglieder", workspaceMembersPath(id), "account")]
      : []),
    ...(canManageGroups
      ? [entry("Gruppen", workspaceGroupsPath(id), "users")]
      : []),
    ...(canManageRoles
      ? [entry("Rollen", workspaceRolesPath(id), "shield")]
      : []),
    ...(canManageMembers
      ? [entry("Zugriffe", workspaceAccessPath(id), "key")]
      : []),
    // canRename: what makes an owner, who sets the rules.
    ...(canRename || canInspect
      ? [entry("Persönliche Bereiche", personalAreasPath(id), "lock")]
      : []),
    ...(canManageCatalogs
      ? [
          entry("Felder", workspaceFieldsPath(id), "columns"),
          entry(
            "Status und Typen",
            workspaceCatalogsPath(id, "status"),
            "taskDone",
          ),
          entry("Etiketten", workspaceCatalogsPath(id, "etiketten"), "tag"),
          entry(
            "Seitentypen",
            workspaceCatalogsPath(id, "seitentypen"),
            "file",
          ),
          entry("Synonyme", workspaceCatalogsPath(id, "synonyme"), "knowledge"),
        ]
      : []),
    ...(canManageSettings
      ? [entry("Schutz vor Bots", workspaceBotsPath(id), "shieldCheck")]
      : []),
    entry("Export", workspaceExportPath(id), "download"),
  ];
}

/** Areas that every member may read, for an account that finds them in no settings frame. */
export const readableAreas = ({
  id,
  canManageGroups,
  canManageCatalogs,
}: NavWorkspace): SettingsEntry[] => [
  ...(canManageGroups
    ? []
    : [
        {
          title: "Gruppen",
          href: workspaceGroupsPath(id),
          icon: "users" as const,
        },
      ]),
  ...(canManageCatalogs
    ? []
    : [
        {
          title: "Felder",
          href: workspaceFieldsPath(id),
          icon: "columns" as const,
        },
        {
          title: "Kataloge",
          href: workspaceCatalogsPath(id, "status"),
          icon: "tag" as const,
        },
      ]),
];

/** What the frame of the instance leads to, in groups. */
export const INSTANCE_GROUPS: readonly (readonly SettingsEntry[])[] = [
  [
    {
      title: "Übersicht",
      href: ADMIN_OVERVIEW_PATH,
      icon: "dashboard",
      isInBar: true,
    },
  ],
  [
    { title: "Workspaces", href: ADMIN_PATH, icon: "building" },
    {
      title: "Konten",
      href: ADMIN_ACCOUNTS_PATH,
      icon: "users",
      isInBar: true,
    },
    { title: "Speicher", href: ADMIN_STORAGE_PATH, icon: "hardDrive" },
  ],
  [
    { title: "Protokoll", href: ADMIN_LOG_PATH, icon: "log", isInBar: true },
    {
      title: "Schutz der Anmeldung",
      href: ADMIN_SIGN_IN_PATH,
      icon: "shieldCheck",
    },
    { title: "Virenscan", href: ADMIN_SCAN_PATH, icon: "bug" },
  ],
  [{ title: "Einstellungen", href: ADMIN_SETTINGS_PATH, icon: "settings" }],
];

const ACCOUNT: SettingsEntry[] = [
  { title: "Profil", href: ACCOUNT_PATH, icon: "account" },
  { title: "Sicherheit", href: ACCOUNT_SECURITY_PATH, icon: "shield" },
  { title: "API-Tokens", href: API_TOKENS_PATH, icon: "agent" },
  { title: "Darstellung", href: APPEARANCE_PATH, icon: "palette" },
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
    return { title: "Persönliche Einstellungen", entries: ACCOUNT };
  }
  for (const workspace of workspaces) {
    const entries = workspaceSettings(workspace);
    const isCatalogs =
      workspace.canManageCatalogs &&
      within(pathname, workspaceCatalogsPath(workspace.id));
    if (isCatalogs || entries.some(({ href }) => within(pathname, href))) {
      return { title: workspace.name, workspaceId: workspace.id, entries };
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
    .filter(({ href }) => within(address, href))
    .sort((a, b) => b.href.length - a.href.length)[0];
}
