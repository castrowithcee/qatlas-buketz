/** Paths the access rules refer to. Everything not listed as public needs a session. */

export const HOME_PATH = "/";
export const ACCOUNT_PATH = "/konto";
export const ACCOUNT_SECURITY_PATH = `${ACCOUNT_PATH}/sicherheit`;
export const APPEARANCE_PATH = `${ACCOUNT_PATH}/darstellung`;
export const ACCOUNT_CALENDAR_PATH = `${ACCOUNT_PATH}/kalender`;
export const KNOWLEDGE_PATH = "/wissen";
export const NOTIFICATIONS_PATH = "/hinweise";
/** Marks the notification as read and leads to what it is about. For a whole page load, not for a link. */
export const openNotificationPath = (notificationId: string) =>
  `${NOTIFICATIONS_PATH}/${notificationId}`;
export const NOTIFICATION_SETTINGS_PATH = `${NOTIFICATIONS_PATH}/einstellungen`;
/** Shows notifications on a device. In the root, so that it can open every page of the app. */
export const SERVICE_WORKER_PATH = "/sw.js";
export const SEARCH_PATH = "/suche";
export const TRASH_PATH = "/papierkorb";
/** The trash with only what was deleted in this place. */
export const placeTrashPath = (placeId: string) =>
  `${TRASH_PATH}?ort=${placeId}`;
export const SIGN_IN_PATH = "/anmelden";
/** Gives the challenge against bots of a sign-in, and takes the token of one. See APP_PARAM. */
export const SIGN_IN_PROTECTION_PATH = `${SIGN_IN_PATH}/schutz`;
/**
 * Where a person connects an assistant (src/lib/assistants), or reads in the parameter `error` why that did not work. For
 * a session only: whoever has none comes to SIGN_IN_PATH with the same parameters.
 */
export const CONNECT_ASSISTANT_PATH = "/verbinden";
/**
 * The query of a page as it came, which src/proxy.ts hands on: a page gets it only taken apart, and a signed one does not
 * survive that.
 */
export const PAGE_QUERY_HEADER = "x-qatlas-one-query";
/** For assistants. It lets in no session, and what its tools do goes through the API. */
export const MCP_PATH = "/mcp";
/** Where an assistant finds out how to sign in, also with the path of what it wants to use after it. */
export const PROTECTED_RESOURCE_PATH = "/.well-known/oauth-protected-resource";
export const AUTHORIZATION_SERVER_PATH =
  "/.well-known/oauth-authorization-server";
export const FORGOT_PASSWORD_PATH = "/passwort-vergessen";
export const NEW_PASSWORD_PATH = "/passwort-neu";
/** Source code and licenses, open to everybody who reaches the instance (AGPL-3.0 section 13). */
export const LICENSES_PATH = "/lizenzen";
export const LIBRARY_NOTICES_PATH = "/lizenzen/bibliotheken";
export const TOTP_SETUP_PATH = "/konto/zwei-faktor";
export const ADMIN_PATH = "/admin";
export const ADMIN_OVERVIEW_PATH = "/admin/uebersicht";
export const ADMIN_ACCOUNTS_PATH = "/admin/konten";
export const ADMIN_STORAGE_PATH = "/admin/speicher";
export const ADMIN_LOG_PATH = "/admin/protokoll";
export const ADMIN_SETTINGS_PATH = "/admin/einstellungen";
export const ADMIN_SCAN_PATH = "/admin/virenscan";
/** How the sign-in of Qatlas One itself is protected against bots. */
export const ADMIN_SIGN_IN_PATH = "/admin/anmeldung";
/** Whether the overview of the instance knows of a trouble, for its admins alone. */
export const INSTANCE_TROUBLE_PATH = "/api/instance-trouble";
export const API_TOKENS_PATH = "/konto/tokens";
/** The entry of one token on that page. */
export const apiTokenAnchor = (tokenId: string) => `token-${tokenId}`;
export const apiTokenPath = (tokenId: string) =>
  `${API_TOKENS_PATH}#${apiTokenAnchor(tokenId)}`;
export function workspaceMembersPath(workspaceId: string): string {
  return `/workspaces/${workspaceId}/mitglieder`;
}
export function workspaceGroupsPath(workspaceId: string): string {
  return `/workspaces/${workspaceId}/gruppen`;
}
export type AccessView = "personen" | "orte" | "externe" | "links";
/** Who has access to what: the view, what is searched for and whose access is open. */
export function workspaceAccessPath(
  workspaceId: string,
  {
    view = "personen",
    search,
    person,
  }: { view?: AccessView; search?: string; person?: string } = {},
): string {
  const query = new URLSearchParams();
  if (view !== "personen") query.set("sicht", view);
  if (search) query.set("suche", search);
  if (person) query.set("person", person);
  const rest = query.size > 0 ? `?${query}` : "";
  return `/workspaces/${workspaceId}/zugriffe${rest}`;
}
/** Who did what in the workspace. */
export function workspaceLogPath(workspaceId: string): string {
  return `/workspaces/${workspaceId}/protokoll`;
}
export function workspaceRolesPath(workspaceId: string): string {
  return `/workspaces/${workspaceId}/rollen`;
}
export function workspaceRolePath(workspaceId: string, roleId: string): string {
  return `${workspaceRolesPath(workspaceId)}/${roleId}`;
}
export function myTasksPath(workspaceId: string): string {
  return `/workspaces/${workspaceId}/aufgaben`;
}
export function workspaceProjectsPath(workspaceId: string): string {
  return `/workspaces/${workspaceId}/projekte`;
}
/** The pages the catalogs of a workspace are spread over. */
export const CATALOG_AREAS = ["status", "etiketten", "synonyme"] as const;
export type CatalogArea = (typeof CATALOG_AREAS)[number];
/** Without an area: the address that leads on to one, old anchors included. */
export function workspaceCatalogsPath(
  workspaceId: string,
  area?: CatalogArea,
): string {
  const base = `/workspaces/${workspaceId}/kataloge`;
  return area ? `${base}/${area}` : base;
}
export function workspaceFieldsPath(workspaceId: string): string {
  return `/workspaces/${workspaceId}/felder`;
}
export function workspaceSettingsPath(workspaceId: string): string {
  return `/workspaces/${workspaceId}/einstellungen`;
}
export function workspaceAgentsPath(workspaceId: string): string {
  return `${workspaceSettingsPath(workspaceId)}/agents`;
}
/** What agents are told about how to work here. */
export function workspaceInstructionsPath(workspaceId: string): string {
  return `${workspaceSettingsPath(workspaceId)}/anweisungen`;
}
export function workspaceTemplatesPath(workspaceId: string): string {
  return `${workspaceSettingsPath(workspaceId)}/vorlagen`;
}
export function workspaceExportPath(workspaceId: string): string {
  return `${workspaceSettingsPath(workspaceId)}/export`;
}
/** What the workspace holds, stores and how it is used. */
export function workspaceUsagePath(workspaceId: string): string {
  return `${workspaceSettingsPath(workspaceId)}/uebersicht`;
}
/** Everything public in the workspace, for its owners. */
export function workspacePublicSharesPath(workspaceId: string): string {
  return `${workspaceSettingsPath(workspaceId)}/freigaben`;
}
/** How the forms and sign-ins of its apps are protected against bots. */
export function workspaceBotsPath(workspaceId: string): string {
  return `${workspaceSettingsPath(workspaceId)}/bots`;
}
const WORKSPACE_BOTS = /^\/workspaces\/[^/]+\/einstellungen\/bots$/;
/** Where an admin tries out the keys of a widget of Cloudflare Turnstile. */
export const isTurnstileKeysPath = (pathname: string) =>
  pathname === ADMIN_SIGN_IN_PATH || WORKSPACE_BOTS.test(pathname);
export function projectPath(workspaceId: string, projectId: string): string {
  return `/workspaces/${workspaceId}/projekte/${projectId}`;
}

/** The project that a page belongs to, undefined for a page outside of projects. */
export const projectOfPath = (pathname: string): string | undefined =>
  /^\/workspaces\/[^/]+\/projekte\/([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})(?:\/|$)/i.exec(
    pathname,
  )?.[1];
export function projectDocumentationPath(
  workspaceId: string,
  projectId: string,
): string {
  return `${projectPath(workspaceId, projectId)}/dokumentation`;
}
export function projectSettingsPath(
  workspaceId: string,
  projectId: string,
): string {
  return `${projectPath(workspaceId, projectId)}/einstellungen`;
}
export function projectFieldsPath(
  workspaceId: string,
  projectId: string,
): string {
  return `${projectSettingsPath(workspaceId, projectId)}/felder`;
}
export function projectTrashPath(
  workspaceId: string,
  projectId: string,
): string {
  return `${projectSettingsPath(workspaceId, projectId)}/papierkorb`;
}
export function projectImportPath(
  workspaceId: string,
  projectId: string,
  importId?: string,
): string {
  const base = `${projectSettingsPath(workspaceId, projectId)}/import`;
  return importId ? `${base}/${importId}` : base;
}
export function projectWebhooksPath(
  workspaceId: string,
  projectId: string,
): string {
  return `${projectSettingsPath(workspaceId, projectId)}/webhooks`;
}
export function newTaskPath(workspaceId: string, projectId: string): string {
  return `${projectPath(workspaceId, projectId)}/aufgaben/neu`;
}
export function taskPath(
  workspaceId: string,
  projectId: string,
  taskId: string,
): string {
  return `${projectPath(workspaceId, projectId)}/aufgaben/${taskId}`;
}
export function commentPath(
  workspaceId: string,
  projectId: string,
  taskId: string,
  commentId: string,
): string {
  return `${taskPath(workspaceId, projectId, taskId)}?kommentar=${commentId}`;
}
/** Invitation links (/einladung/<token>); the path carries a one-time token. */
export const INVITATION_PREFIX = "/einladung/";
/** POST target of the invitation form; the token travels in the body. */
export const INVITATION_ACCEPT_PATH = "/einladung/annehmen";

/** PWA install assets; the browser fetches them without a session (and without cookies for the manifest). */
export const MANIFEST_PATH = "/manifest.webmanifest";
/** There is none, but browsers ask for it on their own. */
export const FAVICON_PATH = "/favicon.ico";
export const APPLE_ICON_PATH = "/apple-icon";
export const ICON_PATHS = {
  small: "/icon/192",
  large: "/icon/512",
  maskable: "/icon/maskable",
} as const;

const PUBLIC_PAGES = new Set([
  SIGN_IN_PATH,
  SIGN_IN_PROTECTION_PATH,
  FORGOT_PASSWORD_PATH,
  NEW_PASSWORD_PATH,
  LICENSES_PATH,
  LIBRARY_NOTICES_PATH,
  MANIFEST_PATH,
  APPLE_ICON_PATH,
  FAVICON_PATH,
  SERVICE_WORKER_PATH,
  ...Object.values(ICON_PATHS),
  ...[PROTECTED_RESOURCE_PATH, AUTHORIZATION_SERVER_PATH].flatMap((path) => [
    path,
    path + MCP_PATH,
  ]),
]);

/**
 * The versioned API. Its handlers authenticate themselves (Bearer token or session cookie, see
 * src/lib/api/route.ts), so the proxy does not look for a session there.
 */
export const API_V1_PREFIX = "/api/v1/";

/** The current version of a file, as a download. */
export function fileContentPath(fileId: string): string {
  return `${API_V1_PREFIX}files/${fileId}/content`;
}

/** Below it lies nothing but what a page of the app may show in a frame. */
export const HTML_PAGES_PREFIX = "/api/html-pages/";

/** An HTML file as a page, for a frame of the app. Anybody else gets a download. */
export const htmlPagePath = (fileId: string) => `${HTML_PAGES_PREFIX}${fileId}`;

/** Gives the address of an HTML file with its scripts, by POST and for one start only. */
export const htmlRunPath = (fileId: string) => `/api/html-runs/${fileId}`;

/** What stands in an HTML file, and what of it such a page leaves out. */
export const htmlSourcePath = (fileId: string) => `/api/html-sources/${fileId}`;

/** What is shared with the account in a workspace, without any place. */
export function sharedPagesPath(workspaceId: string): string {
  return `/workspaces/${workspaceId}/geteilt`;
}

/** A page for whoever has a share of it. The address does not tell where the page lies. */
export function sharedPagePath(workspaceId: string, pageId: string): string {
  return `${sharedPagesPath(workspaceId)}/${pageId}`;
}

/** A file that a shared page shows. Only for whoever has a share of the page. */
export function sharedFileContentPath(pageId: string, fileId: string): string {
  return `${API_V1_PREFIX}shared-pages/${pageId}/files/${fileId}/content`;
}

/** The rules of a workspace for looking into personal areas, and what is running. */
export function personalAreasPath(workspaceId: string): string {
  return `/workspaces/${workspaceId}/persoenliche-bereiche`;
}
export function personalAreasLogPath(workspaceId: string): string {
  return `${personalAreasPath(workspaceId)}/protokoll`;
}
/** What of it concerns the own area: the rules that count and who looked into it. */
export function ownInspectionsPath(workspaceId: string): string {
  return `${workspacePersonalPath(workspaceId)}/zugriffe`;
}

const INSPECTION_PAGES = /^\/workspaces\/[^/]+\/einsicht\//;
/** Loading such an address opens an object and is noted, so nothing may do it ahead of time or by itself. */
export const isInspectionPath = (path: string) => INSPECTION_PAGES.test(path);

/** Whether an own inspection is still open. Opens and notes nothing. */
export function inspectionStatePath(
  workspaceId: string,
  inspectionId: string,
): string {
  return `/api/inspections/${inspectionId}?workspace=${workspaceId}`;
}

/** What an opened inspection of a personal area shows (src/lib/inspection), or one object of it. */
export function inspectionPath(
  workspaceId: string,
  inspectionId: string,
  object?: { kind: keyof typeof INSPECTED_SEGMENTS; id: string },
): string {
  const base = `/workspaces/${workspaceId}/einsicht/${inspectionId}`;
  return object
    ? `${base}/${INSPECTED_SEGMENTS[object.kind]}/${object.id}`
    : base;
}
const INSPECTED_SEGMENTS = {
  project: "projekte",
  page: "seiten",
  task: "aufgaben",
  board: "boards",
  file: "dateien",
  base: "bases",
  base_table: "tabellen",
  base_entry: "eintraege",
} as const;

/** A file of an inspected area. Each load is noted in the log of the inspection. Not for a token. */
export function inspectedFileContentPath(
  inspectionId: string,
  fileId: string,
): string {
  return `/api/inspections/${inspectionId}/files/${fileId}/content`;
}

const PUBLIC_SHARE_PREFIX = "/s/";

/** What everybody reads who has the link. The token in it is the secret; without a page its first one. */
export function publicSharePath(token: string, pageId?: string): string {
  const path = `${PUBLIC_SHARE_PREFIX}${token}`;
  return pageId ? `${path}/${pageId}` : path;
}

/** A file that a public page shows. */
export function publicFilePath(
  token: string,
  pageId: string,
  fileId: string,
): string {
  return `${publicSharePath(token, pageId)}/dateien/${fileId}`;
}

/** The image that is the symbol of a public page. */
export function publicSymbolPath(token: string, imageId: string): string {
  return `${publicSharePath(token)}/symbole/${imageId}`;
}

const CALENDAR_FEED_PREFIX = "/kalender/";

/** The calendar of a subscription. The token in it is the secret, see src/lib/calendars/feed.ts. */
export const calendarFeedPath = (token: string) =>
  `${CALENDAR_FEED_PREFIX}${token}.ics`;

const CALENDAR_FEED = /^\/kalender\/[^/]+$/;
/** Whether there is anything at an address below the prefix at all. */
export const isCalendarFeedRoute = (pathname: string): boolean =>
  CALENDAR_FEED.test(pathname);

const GUEST_PREFIX = "/g/";

/** Where people without an account come to a board. Its answer is the same for every ID. */
export const guestBoardPath = (linkId: string): string =>
  `${GUEST_PREFIX}${linkId}`;

/** The link to pass on. What follows the # reaches no server and no log. */
export const guestLinkPath = (linkId: string, secret: string): string =>
  `${guestBoardPath(linkId)}#${secret}`;

/** Where a guest comes in, with the secret in the body. */
export const guestJoinPath = (linkId: string): string =>
  `${guestBoardPath(linkId)}/beitritt`;
/** What the guest may see now. Deleted, the browser forgets who the guest was. */
export const guestSessionPath = (linkId: string): string =>
  `${guestBoardPath(linkId)}/sitzung`;
/** Takes the images of a guest. */
export const guestImagesPath = (linkId: string): string =>
  `${guestBoardPath(linkId)}/bilder`;
/** An image that the board shows. */
export const guestImagePath = (linkId: string, fileId: string): string =>
  `${guestImagesPath(linkId)}/${fileId}`;

const GUEST_ROUTE = /^\/g\/[^/]+\/(?:beitritt|sitzung|bilder(?:\/[^/]+)?)$/;
/** Whether an address below the prefix is one of these instead of a page. */
export const isGuestRoute = (pathname: string): boolean =>
  GUEST_ROUTE.test(pathname);

const PUBLIC_CONTENT = /^\/s\/[^/]+\/(?:symbole\/[^/]+|[^/]+\/dateien\/[^/]+)$/;
/** Whether an address below the prefix is that of a file or image instead of a page. */
export const isPublicContentPath = (pathname: string): boolean =>
  PUBLIC_CONTENT.test(pathname);

/** What publicSharePath was made of; null for any other address. */
export function readPublicSharePath(
  pathname: string,
): { token: string; pageId: string | null } | null {
  const [, token, pageId = null] =
    /^\/s\/([^/]+)(?:\/([^/]+))?$/.exec(pathname) ?? [];
  return token ? { token, pageId } : null;
}

/** The addresses within one public share. */
export type PublicAddresses = {
  page: (page: { id: string; title: string }) => string;
  file: (pageId: string, fileId: string) => string;
  symbol: (imageId: string) => string;
};

const MAX_SLUG_LENGTH = 60;
const UMLAUTS: Record<string, string> = { ä: "ae", ö: "oe", ü: "ue", ß: "ss" };
/** Empty for a title without any letter or digit that an address keeps readable. */
const slugOf = (title: string) =>
  title
    .toLowerCase()
    .normalize("NFC")
    .replace(/[äöüß]/g, (letter) => UMLAUTS[letter]!)
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-/, "")
    .slice(0, MAX_SLUG_LENGTH)
    .replace(/-$/, "");

/** On the domain of a teamspace. The link, which is a secret, is in none of them. */
const DOMAIN_ADDRESSES: PublicAddresses = {
  page: ({ id, title }) => {
    const slug = slugOf(title);
    return `/${slug && `${slug}-`}${id.replaceAll("-", "")}`;
  },
  file: (pageId, fileId) => `/dateien/${pageId}/${fileId}`,
  symbol: (imageId) => `/symbole/${imageId}`,
};

export const publicAddresses = (
  token: string,
  onDomain: boolean,
): PublicAddresses =>
  onDomain
    ? DOMAIN_ADDRESSES
    : {
        page: ({ id }) => publicSharePath(token, id),
        file: (pageId, fileId) => publicFilePath(token, pageId, fileId),
        symbol: (imageId) => publicSymbolPath(token, imageId),
      };

const DOMAIN_PAGE =
  /^\/(?:[a-z\d-]{0,200}-)?([\da-f]{8})([\da-f]{4})([\da-f]{4})([\da-f]{4})([\da-f]{12})$/i;
const DOMAIN_CONTENT = /^\/(?:dateien\/[\da-f-]{36}|symbole)\/[\da-f-]{36}$/i;

export type DomainAddress =
  /** pageId null: the first page. */
  | { kind: "page"; pageId: string | null }
  | { kind: "content" }
  | { kind: "icon" }
  | { kind: "robots" };

/** Everything that there is on the domain of a teamspace; null for any other address. */
export function readDomainPath(pathname: string): DomainAddress | null {
  if (pathname === HOME_PATH) return { kind: "page", pageId: null };
  if (pathname === "/robots.txt") return { kind: "robots" };
  if (pathname === ICON_PATHS.small) return { kind: "icon" };
  if (DOMAIN_CONTENT.test(pathname)) return { kind: "content" };
  const id = DOMAIN_PAGE.exec(pathname)?.slice(1).join("-").toLowerCase();
  return id ? { kind: "page", pageId: id } : null;
}

const DOMAIN_ROUTE_PREFIX = "/eigene-domain/";
/** The route behind an address on a domain. Only src/proxy.ts leads there. */
export const domainRoutePath = (hostname: string, pathname: string) =>
  `${DOMAIN_ROUTE_PREFIX}${hostname}${pathname === HOME_PATH ? "" : pathname}`;
export const isDomainRoute = (pathname: string) =>
  pathname.startsWith(DOMAIN_ROUTE_PREFIX);

/**
 * "public-share", "public-app-data" and "guest-board" know neither sessions of the app nor tokens, see src/proxy.ts.
 * "app-look" is there for everybody and looks for a session itself, because that decides what it shows.
 */
export type PathKind =
  | "public"
  | "public-share"
  | "calendar-feed"
  | "public-app-data"
  | "guest-board"
  | "app-look"
  | "page"
  | "api"
  | "api-v1";

/**
 * Deny by default: a new route is protected unless it is added here. Static build assets
 * are excluded earlier by the proxy matcher.
 */
export function classifyPath(pathname: string): PathKind {
  if (PUBLIC_PAGES.has(pathname)) return "public";
  if (pathname.startsWith(INVITATION_PREFIX)) return "public";
  if (pathname.startsWith(PUBLIC_SHARE_PREFIX)) return "public-share";
  if (pathname.startsWith(CALENDAR_FEED_PREFIX)) return "calendar-feed";
  if (pathname.startsWith(PUBLIC_APP_DATA_PREFIX)) return "public-app-data";
  if (pathname.startsWith(GUEST_PREFIX)) return "guest-board";
  if (APP_LOOK.test(pathname)) return "app-look";
  if (pathname === "/api/health") return "public";
  if (pathname === "/api/auth" || pathname.startsWith("/api/auth/")) {
    return "public";
  }
  if (
    pathname === "/api/v1" ||
    pathname.startsWith(API_V1_PREFIX) ||
    pathname === MCP_PATH
  ) {
    return "api-v1";
  }
  if (pathname === "/api" || pathname.startsWith("/api/")) return "api";
  return "page";
}

export function workspaceTeamspacesPath(workspaceId: string): string {
  return `/workspaces/${workspaceId}/wissen`;
}

/** The form for a new teamspace. */
export function newTeamspacePath(workspaceId: string): string {
  return `${workspaceTeamspacesPath(workspaceId)}/neu`;
}

export function teamspacePath(
  workspaceId: string,
  teamspaceId: string,
): string {
  return `${workspaceTeamspacesPath(workspaceId)}/${teamspaceId}`;
}

export function workspaceBasesPath(workspaceId: string): string {
  return `/workspaces/${workspaceId}/bases`;
}

/** The form for a new base. */
export function newBasePath(workspaceId: string): string {
  return `${workspaceBasesPath(workspaceId)}/neu`;
}

/** Leads on to the first table. */
export function basePath(workspaceId: string, baseId: string): string {
  return `${workspaceBasesPath(workspaceId)}/${baseId}`;
}

export function baseTablesPath(workspaceId: string, baseId: string): string {
  return `${basePath(workspaceId, baseId)}/tabellen`;
}

export function baseRelationsPath(workspaceId: string, baseId: string): string {
  return `${basePath(workspaceId, baseId)}/beziehungen`;
}

/** The pages that show the base. */
export function baseUsagePath(workspaceId: string, baseId: string): string {
  return `${basePath(workspaceId, baseId)}/verwendung`;
}

export function baseRulesPath(workspaceId: string, baseId: string): string {
  return `${basePath(workspaceId, baseId)}/regeln`;
}

/** The apps of the base, for whoever sees the base. */
export const baseAppsPath = (workspaceId: string, baseId: string) =>
  `${basePath(workspaceId, baseId)}/apps`;
/** Leads on to the app itself, or to the list of them while it is not published. */
export const baseAppEntryPath = (
  workspaceId: string,
  baseId: string,
  appId: string,
) => `${baseAppsPath(workspaceId, baseId)}/${appId}`;

/** The apps of whoever has nothing else, and below it every app at an address of its own. */
export const APPS_PATH = "/a";
/**
 * An app for whoever uses it, without a word about its base, or one page of it. `address` is the name that was chosen
 * for it or its id. Without a session the sign-in of the app is in the same place.
 */
export const appAddressPath = (address: string, pageId?: string | null) =>
  `${APPS_PATH}/${address}${pageId ? `/${pageId}` : ""}`;
/** What a device needs to put the app on its home screen. */
export const appManifestPath = (address: string) =>
  `${appAddressPath(address)}/manifest.webmanifest`;
export type AppIcon = "180" | "192" | "512" | "maskable";
export const appIconPath = (address: string, icon: AppIcon) =>
  `${appAddressPath(address)}/symbol/${icon}`;

/** Behind the sign-in there, for everybody who is shown that. */
export const appSignInPicturePath = (address: string) =>
  `${appAddressPath(address)}/anmeldebild`;

const APP_LOOK =
  /^\/a\/[^/]+\/(?:manifest\.webmanifest|anmeldebild|symbol\/[^/]+)$/;
const APP_PAGE = /^\/a(\/([^/]+)(?:\/[^/]+)?)$/;
/** What stands for the app in its address or that of one of its pages, null for any other address. */
export const appAddressIn = (pathname: string): string | null =>
  APP_PAGE.exec(pathname)?.[2] ?? null;
const APP_SIGN_IN_PREFIX = "/app-anmeldung";
/** The route behind the address of an app without a session, null for any other address. Only src/proxy.ts leads there. */
export function appSignInRoute(pathname: string): string | null {
  const below = APP_PAGE.exec(pathname)?.[1];
  return below ? APP_SIGN_IN_PREFIX + below : null;
}
export const isAppSignInRoute = (pathname: string) =>
  pathname === APP_SIGN_IN_PREFIX ||
  pathname.startsWith(`${APP_SIGN_IN_PREFIX}/`);

/** At the address of an app that everybody opens: asks for its sign-in instead. */
export const APP_SIGN_IN_PARAM = "anmelden";
const PUBLIC_APP_PREFIX = "/app-oeffentlich";
/**
 * The route behind the address of an app for whoever gets it only as everybody does, null for any other address. Only
 * src/proxy.ts leads there.
 */
export function publicAppRoute(pathname: string): string | null {
  const below = APP_PAGE.exec(pathname)?.[1];
  return below ? PUBLIC_APP_PREFIX + below : null;
}
export const isPublicAppRoute = (pathname: string) =>
  pathname === PUBLIC_APP_PREFIX ||
  pathname.startsWith(`${PUBLIC_APP_PREFIX}/`);
const PUBLIC_APP_DATA_PREFIX = "/app-daten/";
/** Below it is what everybody loads of a public app, named as in the API. */
export const publicAppDataPath = (appId: string) =>
  `${PUBLIC_APP_DATA_PREFIX}${appId}`;
const PUBLIC_FORM =
  /^\/app-daten\/[^/]+\/pages\/[^/]+\/blocks\/[^/]+\/(?:challenge|submissions|own-entry(?:\/(?:challenge|changes))?)$/;
/**
 * The only paths there that take something: a form that somebody without an account has filled in, the secret that opens
 * what they sent before, and the token of the challenge against bots.
 */
export const isPublicFormPath = (pathname: string) =>
  PUBLIC_FORM.test(pathname);

const EDIT_LINK = /^#angaben=([^.]*)\.?(.*)$/;
/**
 * The link to change what was sent with the form in this block. The secret follows the #, so it reaches no server and no
 * log.
 */
export const editLinkPath = (
  address: string,
  { pageId, blockId }: { pageId: string; blockId: string },
  secret: string,
) => `${appAddressPath(address, pageId)}#angaben=${blockId}.${secret}`;
/** What such a link says after its #, also one of which a part is missing. Null for anything else. */
export function readEditLink(
  hash: string,
): { blockId: string; secret: string } | null {
  const [, blockId, secret] = EDIT_LINK.exec(hash) ?? [];
  return blockId === undefined ? null : { blockId, secret: secret! };
}

const FORMER_APP_PAGE =
  /^\/workspaces\/[^/]+\/apps\/([\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12})(?:\/([a-z][a-z\d]{11}))?$/;
/** Where somebody without a session is sent who asks for a page. That of an app by its former address has its own sign-in. */
export function signInPathFor(pathname: string): string {
  const [, appId, pageId] = FORMER_APP_PAGE.exec(pathname) ?? [];
  return appId ? appAddressPath(appId, pageId) : SIGN_IN_PATH;
}

/** The parameter that names the app: to come back to, on the pages about a password, and at SIGN_IN_PROTECTION_PATH. */
export const APP_PARAM = "app";
/** One of these pages, on the way that began at the sign-in of an app. */
export const passwordPath = (
  page: typeof FORGOT_PASSWORD_PATH | typeof NEW_PASSWORD_PATH,
  address: string | null,
) => (address ? `${page}?${APP_PARAM}=${address}` : page);

/** For the sign-in of this app, or null for that of Qatlas One itself. */
export const signInProtectionPath = (address: string | null) =>
  address
    ? `${SIGN_IN_PROTECTION_PATH}?${APP_PARAM}=${address}`
    : SIGN_IN_PROTECTION_PATH;

/** The former address of an app, which leads on to the one it has now. */
export const baseAppPath = (workspaceId: string, appId: string) =>
  `/workspaces/${workspaceId}/apps/${appId}`;
/** One page of it, by the id that it has in the app. */
export const baseAppPagePath = (
  workspaceId: string,
  appId: string,
  pageId: string,
) => `${baseAppPath(workspaceId, appId)}/${pageId}`;
/** What a block on a page shows of it, see einbettung/route.ts. */
export const baseAppEmbeddedPath = (workspaceId: string, appId: string) =>
  `${baseAppPath(workspaceId, appId)}/einbettung`;
/** Its editor, or that of one page, for whoever manages its base. */
export const baseAppEditorPath = (
  workspaceId: string,
  appId: string,
  pageId?: string,
) =>
  `${baseAppPath(workspaceId, appId)}/bearbeiten${pageId ? `/${pageId}` : ""}`;
/** In place of a person in the address below: as everybody gets the app without an account. */
export const WITHOUT_ACCOUNT_ID = "ohne-konto";
/** The app, or one page of it, with the eyes of a person who has access to it. For whoever manages its base. */
export const baseAppSeenAsPath = (
  workspaceId: string,
  appId: string,
  personId: string,
  pageId?: string,
) =>
  `${baseAppPath(workspaceId, appId)}/ansehen-als/${personId}${pageId ? `/${pageId}` : ""}`;
/** What its pages load. Not a page itself: these answers have headers of their own, also a policy for a file. */
export const appSeenAsDataPath = (
  workspaceId: string,
  appId: string,
  personId: string,
) => `${baseAppSeenAsPath(workspaceId, appId, personId)}/daten`;
/** The stored draft, or one page of it, as the app will look. For whoever manages its base. */
export const baseAppDraftPath = (
  workspaceId: string,
  appId: string,
  pageId?: string,
) => `${baseAppPath(workspaceId, appId)}/entwurf${pageId ? `/${pageId}` : ""}`;
/** What the pages of the editor and of that view load of the draft. */
export const appDraftDataPath = (workspaceId: string, appId: string) =>
  `${baseAppDraftPath(workspaceId, appId)}/daten`;
/** Whether it is data of either of the two, whose files keep their own policy. */
export const isAppSeenAsData = (pathname: string) =>
  /^\/workspaces\/[^/]+\/apps\/[^/]+\/(ansehen-als\/[^/]+|entwurf)\/daten\/./.test(
    pathname,
  );

/** What was done with the entries of a base. */
export const baseHistoryPath = (workspaceId: string, baseId: string) =>
  `${basePath(workspaceId, baseId)}/verlauf`;

export function baseTablePath(
  workspaceId: string,
  baseId: string,
  tableId: string,
): string {
  return `${baseTablesPath(workspaceId, baseId)}/${tableId}`;
}

/** The parameter of a table that names the entry to open. */
export const ENTRY_PARAM = "eintrag";

/** The table with this entry open. */
export function baseEntryPath(
  workspaceId: string,
  baseId: string,
  tableId: string,
  entryId: string,
): string {
  return `${baseTablePath(workspaceId, baseId, tableId)}?${ENTRY_PARAM}=${entryId}`;
}

/** Beside ENTRY_PARAM: the comment that is to be shown, and the notification that is read with that. */
export const COMMENT_PARAM = "kommentar";
export const NOTIFICATION_PARAM = "hinweis";
/** As COMMENT_PARAM: whichever is the last one by then. */
export const LAST_COMMENT = "letzter";

/** The entry at one of its comments. */
export function baseCommentPath(
  workspaceId: string,
  baseId: string,
  tableId: string,
  entryId: string,
  commentId: string,
): string {
  return `${baseEntryPath(workspaceId, baseId, tableId, entryId)}&${COMMENT_PARAM}=${commentId}`;
}

/** What happened to one entry. */
export const baseEntryHistoryPath = (
  workspaceId: string,
  baseId: string,
  tableId: string,
  entryId: string,
) =>
  `${baseTablePath(workspaceId, baseId, tableId)}/eintraege/${entryId}/verlauf`;

export function baseFieldsPath(
  workspaceId: string,
  baseId: string,
  tableId: string,
): string {
  return `${baseTablePath(workspaceId, baseId, tableId)}/felder`;
}

/** The personal areas of a workspace that the account sees; the own one opens here. */
export function workspacePersonalPath(workspaceId: string): string {
  return `/workspaces/${workspaceId}/persoenlich`;
}

/** A personal area, the own one or one the account is invited to. */
export function personalPath(workspaceId: string, personalId: string): string {
  return `${workspacePersonalPath(workspaceId)}/${personalId}`;
}

type Place = { kind: "project" | "teamspace" | "personal"; id: string };
type FilePlace = { kind: Place["kind"] | "base"; id: string };
const PLACE_PATHS = {
  project: projectPath,
  teamspace: teamspacePath,
  base: basePath,
  personal: personalPath,
};

/** The page of a project, teamspace or base itself. */
export const placeHomePath = (workspaceId: string, place: FilePlace): string =>
  PLACE_PATHS[place.kind](workspaceId, place.id);

/** Where the page tree of a place is shown. */
export function placePagesPath(workspaceId: string, place: Place): string {
  if (place.kind === "project") {
    return projectDocumentationPath(workspaceId, place.id);
  }
  return place.kind === "personal"
    ? personalPath(workspaceId, place.id)
    : teamspacePath(workspaceId, place.id);
}

/** The settings of a place, or with a segment such as "/personen" one page of them. */
export function placeSettingsPath(
  workspaceId: string,
  place: FilePlace,
  page = "",
): string {
  const path = PLACE_PATHS[place.kind](workspaceId, place.id);
  return `${path}/einstellungen${page}`;
}

/** The imports of Markdown collections as pages of a place, or one of them. */
export function pageImportPath(
  workspaceId: string,
  place: Place,
  importId?: string,
): string {
  const base = placeSettingsPath(workspaceId, place, "/seiten-import");
  return importId ? `${base}/${importId}` : base;
}

/** The imports into a base, or one of them; `tableId`: a CSV file goes into this table. */
export function baseImportPath(
  workspaceId: string,
  baseId: string,
  importId?: string,
  tableId?: string,
): string {
  const path = placeSettingsPath(
    workspaceId,
    { kind: "base", id: baseId },
    "/import",
  );
  const address = importId ? `${path}/${importId}` : path;
  return tableId ? `${address}?tabelle=${tableId}` : address;
}

/** The form that creates a base from a file. */
export function newImportedBasePath(workspaceId: string): string {
  return `${workspaceBasesPath(workspaceId)}/importieren`;
}

/** Of a page, and with "neu" of the form for a new one. */
export function pagePath(
  workspaceId: string,
  place: Place,
  pageId: string,
): string {
  const base = placePagesPath(workspaceId, place);
  return `${place.kind === "project" ? base : `${base}/seiten`}/${pageId}`;
}

/** Where the boards of a place are listed; without a place those of the whole workspace. */
export function placeBoardsPath(
  workspaceId: string,
  place: Place | null,
): string {
  return place
    ? `${PLACE_PATHS[place.kind](workspaceId, place.id)}/boards`
    : `/workspaces/${workspaceId}/boards`;
}

/** Of a board. */
export function boardPath(
  workspaceId: string,
  place: Place | null,
  boardId: string,
): string {
  return `${placeBoardsPath(workspaceId, place)}/${boardId}`;
}

/** The channel of a project or teamspace at the place itself. */
export const placeChatPath = (
  workspaceId: string,
  place: { kind: "project" | "teamspace"; id: string },
) => `${placeHomePath(workspaceId, place)}/chat`;

export const chatPath = (workspaceId: string) =>
  `/workspaces/${workspaceId}/chat`;
/** No channel has this as its id. */
export const chatBrowsePath = (workspaceId: string) =>
  `${chatPath(workspaceId)}/durchsuchen`;
/** The same is true of this one. */
export const chatThreadsPath = (workspaceId: string) =>
  `${chatPath(workspaceId)}/threads`;
/** Leads on to the direct conversation with somebody, a new one when there is none. */
export const chatPersonPath = (workspaceId: string, accountId: string) =>
  `${chatPath(workspaceId)}/mit/${accountId}`;
export const chatChannelPath = (workspaceId: string, channelId: string) =>
  `${chatPath(workspaceId)}/${channelId}`;
/** The message of a channel, or the reply in its thread, that is to be shown. */
export const CHAT_MESSAGE_PARAM = "nachricht";
/** The thread that is open, by the message that it hangs on. */
export const CHAT_THREAD_PARAM = "thread";
export const chatMessagePath = (
  workspaceId: string,
  channelId: string,
  messageId: string,
) =>
  `${chatChannelPath(workspaceId, channelId)}?${CHAT_MESSAGE_PARAM}=${messageId}`;
export const chatThreadPath = (
  workspaceId: string,
  channelId: string,
  threadId: string,
  replyId?: string,
) =>
  `${chatChannelPath(workspaceId, channelId)}?${CHAT_THREAD_PARAM}=${threadId}${replyId ? `&${CHAT_MESSAGE_PARAM}=${replyId}` : ""}`;

/** A board as an SVG image. The address changes with the board, so that no old picture stays. */
export function boardPicturePath(boardId: string, state: string): string {
  return `${API_V1_PREFIX}boards/${boardId}/svg?v=${state}`;
}

/** What was changed on a task or page, with its earlier versions. Takes the address of the object. */
export const historyPath = (path: string) => `${path}/verlauf`;

/** Where the files of a place are shown, or without a place those of the whole workspace. */
export function filesPath(
  workspaceId: string,
  place: FilePlace | null,
): string {
  if (!place) return `/workspaces/${workspaceId}/dateien`;
  return `${PLACE_PATHS[place.kind](workspaceId, place.id)}/dateien`;
}

/** One folder there; without a folder their top. */
export function fileFolderPath(
  workspaceId: string,
  place: FilePlace | null,
  folderId: string | null,
): string {
  const base = filesPath(workspaceId, place);
  return folderId ? `${base}/ordner/${folderId}` : base;
}

export const cleanupPath = (workspaceId: string, place: FilePlace | null) =>
  `${filesPath(workspaceId, place)}/aufraeumen`;

export function filePath(
  workspaceId: string,
  place: FilePlace | null,
  fileId: string,
): string {
  return `${filesPath(workspaceId, place)}/${fileId}`;
}
