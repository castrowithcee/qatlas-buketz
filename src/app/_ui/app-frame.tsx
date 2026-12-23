"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import type { ReactNode } from "react";
import {
  HOME_PATH,
  KNOWLEDGE_PATH,
  newPagePath,
  pagePath,
  NOTIFICATIONS_PATH,
  projectPath,
  teamspacePath,
} from "@/lib/auth/routes";
import { Icon } from "./icons";
import { FollowPages } from "./live-place";
import { NAV_ENTRIES } from "./nav-entries";
import { PageCommands } from "./page-commands";
import { AddPageLink, PageTree, TreeRow } from "./page-tree";
import { INDENTED } from "./page-tree-part";
import { toggleNode, usePageTrees } from "./page-tree-store";
import { UnreadBadge, UnreadText, useUnreadCount } from "./unread";

export type NavWorkspace = {
  id: string;
  name: string;
  projects: { id: string; name: string; archived: boolean }[];
  /** Those in use, as far as the account may see them. */
  teamspaces: { id: string; name: string; canEdit: boolean }[];
};

const CONTENT_ID = "inhalt";

const within = (pathname: string, href: string) =>
  pathname === href || pathname.startsWith(`${href}/`);

// The teamspaces of a workspace belong to the knowledge entry, not to the start page.
const KNOWLEDGE_PAGES = /^\/workspaces\/[^/]+\/wissen(\/|$)/;

/** Below these addresses the change stream of the workspace is followed anyway (LivePlace). */
const OPEN_PLACE = /^\/workspaces\/([^/]+)\/(?:projekte|wissen)\/[^/]+/;

/** "page" on the address itself, "true" below it. */
function currentPlace(pathname: string, href: string) {
  if (pathname === href) return "page";
  return within(pathname, href) ? "true" : undefined;
}

/** The same for the entries of the navigation. The start page also owns the workspace pages. */
function current(pathname: string, href: string): "page" | "true" | undefined {
  if (pathname === href) return "page";
  if (KNOWLEDGE_PAGES.test(pathname)) {
    return href === KNOWLEDGE_PATH ? "true" : undefined;
  }
  const base = href === HOME_PATH ? "/workspaces" : href;
  return within(pathname, base) ? "true" : undefined;
}

function PlaceLinks({
  label,
  pathname,
  places,
}: {
  label: string;
  pathname: string;
  places: { href: string; name: string }[];
}) {
  return (
    <ul aria-label={label}>
      {places.map(({ href, name }) => (
        <li key={href}>
          <Link
            href={href}
            aria-current={currentPlace(pathname, href)}
            className="hover:bg-hover aria-[current]:bg-active text-muted aria-[current]:text-fg rounded-control min-h-target flex items-center px-2 py-1 text-sm aria-[current]:font-semibold"
          >
            <span className="min-w-0 wrap-anywhere">{name}</span>
          </Link>
        </li>
      ))}
    </ul>
  );
}

/** The teamspaces of a workspace, each with its pages to fold out. */
function TeamspaceLinks({
  workspace,
  pathname,
}: {
  workspace: NavWorkspace;
  pathname: string;
}) {
  const { open } = usePageTrees();
  const shown = workspace.teamspaces.some(({ id }) => open.has(id));
  return (
    <>
      {shown && OPEN_PLACE.exec(pathname)?.[1] !== workspace.id && (
        <FollowPages workspaceId={workspace.id} />
      )}
      <ul aria-label={`Wissen in ${workspace.name}`}>
        {workspace.teamspaces.map(({ id, name, canEdit }) => {
          const place = { kind: "teamspace", id } as const;
          const href = teamspacePath(workspace.id, id);
          const newPage = newPagePath(workspace.id, place);
          // In the open tree the page itself is marked.
          const onPage =
            open.has(id) &&
            pathname !== newPage &&
            pathname.startsWith(pagePath(workspace.id, place, ""));
          return (
            <li key={id}>
              <TreeRow
                name={name}
                href={href}
                current={onPage ? undefined : currentPlace(pathname, href)}
                fold={{
                  open: open.has(id),
                  label: `Seiten von ${name}`,
                  onToggle: () => toggleNode(id),
                }}
                actions={
                  canEdit && (
                    <AddPageLink
                      href={newPage}
                      label={`Seite in ${name} anlegen`}
                    />
                  )
                }
              />
              {open.has(id) && (
                <PageCommands
                  workspaceId={workspace.id}
                  place={place}
                  canEdit={canEdit}
                  className={INDENTED}
                >
                  <PageTree
                    workspaceId={workspace.id}
                    place={place}
                    canEdit={canEdit}
                  />
                </PageCommands>
              )}
            </li>
          );
        })}
      </ul>
    </>
  );
}

/**
 * The frame of the signed-in pages: a sticky bar at the bottom on small screens, a sidebar with the
 * own workspaces and the pages of their teamspaces from `md` on. It holds no forms and no
 * administration.
 */
export function AppFrame({
  workspaces,
  children,
}: {
  workspaces: NavWorkspace[];
  children: ReactNode;
}) {
  const pathname = usePathname();
  const unread = useUnreadCount(pathname);
  return (
    <div className="md:bg-ground flex min-h-dvh flex-col md:flex-row">
      <a
        href={`#${CONTENT_ID}`}
        className="bg-surface text-fg border-control rounded-control min-h-target fixed -top-40 left-2 z-20 inline-flex items-center border px-4 underline focus:top-[calc(env(safe-area-inset-top)+0.5rem)]"
      >
        Zum Inhalt springen
      </a>
      <nav
        data-app-nav
        aria-label="Hauptnavigation"
        className="border-line bg-bg md:bg-ground sticky bottom-0 z-10 order-last border-t pr-[env(safe-area-inset-right)] pb-[env(safe-area-inset-bottom)] pl-[env(safe-area-inset-left)] md:top-0 md:order-none md:h-dvh md:w-[16.5rem] md:shrink-0 md:overflow-y-auto md:border-t-0 md:pt-[env(safe-area-inset-top)] md:pr-0"
      >
        <ul className="flex md:flex-col md:p-2">
          {NAV_ENTRIES.map((entry) => (
            <li key={entry.href} className="min-w-0 flex-auto md:flex-none">
              <Link
                href={entry.href}
                aria-current={current(pathname, entry.href)}
                className="hover:bg-hover md:aria-[current]:bg-active text-muted aria-[current]:text-accent md:aria-[current]:text-fg md:rounded-control md:min-h-target min-w-target relative flex min-h-14 flex-col items-center justify-center gap-1 px-px py-1 text-center text-xs aria-[current]:font-semibold md:flex-row md:justify-start md:gap-2 md:px-2 md:text-sm"
              >
                <Icon name={entry.icon} className="size-5" />
                <span className="max-w-full break-words">
                  {entry.title}
                  {entry.href === NOTIFICATIONS_PATH && (
                    <UnreadText count={unread} />
                  )}
                </span>
                {entry.href === NOTIFICATIONS_PATH && (
                  <UnreadBadge count={unread} />
                )}
              </Link>
            </li>
          ))}
        </ul>
        <div className="hidden flex-col gap-3 p-2 md:flex">
          {workspaces.length === 0 && (
            <p className="text-muted px-2 text-sm">Noch kein Workspace.</p>
          )}
          {workspaces.map((workspace) => {
            // An archived project is listed only while it is open, so that it can be recognised.
            const projects = workspace.projects.filter(
              (project) =>
                !project.archived ||
                within(pathname, projectPath(workspace.id, project.id)),
            );
            return (
              <div key={workspace.id} className="flex flex-col">
                <p className="text-muted px-2 text-xs font-semibold wrap-anywhere">
                  {workspace.name}
                </p>
                {projects.length === 0 ? (
                  <p className="text-muted px-2 text-sm">Keine Projekte.</p>
                ) : (
                  <PlaceLinks
                    label={workspace.name}
                    pathname={pathname}
                    places={projects.map((project) => ({
                      href: projectPath(workspace.id, project.id),
                      name: `${project.name}${project.archived ? " (archiviert)" : ""}`,
                    }))}
                  />
                )}
                {workspace.teamspaces.length > 0 && (
                  <>
                    <p className="text-muted mt-1 px-2 text-xs">Wissen</p>
                    <TeamspaceLinks workspace={workspace} pathname={pathname} />
                  </>
                )}
              </div>
            );
          })}
        </div>
      </nav>
      <div
        id={CONTENT_ID}
        tabIndex={-1}
        className="bg-bg md:border-line md:rounded-content min-w-0 flex-1 pt-[env(safe-area-inset-top)] pr-[env(safe-area-inset-right)] pl-[env(safe-area-inset-left)] md:my-2 md:mr-2 md:border md:pl-0"
      >
        {children}
      </div>
    </div>
  );
}
