"use client";

import Link from "next/link";
import {
  newPagePath,
  pagePath,
  projectPath,
  teamspacePath,
} from "@/lib/auth/routes";
import { FollowPages } from "./live-place";
import { currentPlace, within, type NavWorkspace } from "./nav-entries";
import { PageCommands } from "./page-commands";
import { AddPageLink, PageTree, TreeRow } from "./page-tree";
import { INDENTED } from "./page-tree-part";
import { toggleNode, usePageTrees } from "./page-tree-store";

/** Below these addresses the change stream of the workspace is followed anyway (LivePlace). */
const OPEN_PLACE = /^\/workspaces\/([^/]+)\/(?:projekte|wissen)\/[^/]+/;

export function ProjectLinks({
  workspace,
  pathname,
}: {
  workspace: NavWorkspace;
  pathname: string;
}) {
  // An archived project is listed only while it is open, so that it can be recognised.
  const projects = workspace.projects.filter(
    (project) =>
      !project.archived ||
      within(pathname, projectPath(workspace.id, project.id)),
  );
  if (projects.length === 0) {
    return <p className="text-muted px-2 text-sm">Keine Projekte.</p>;
  }
  return (
    <ul aria-label={workspace.name}>
      {projects.map(({ id, name, archived }) => {
        const href = projectPath(workspace.id, id);
        return (
          <li key={id}>
            <Link
              href={href}
              aria-current={currentPlace(pathname, href)}
              className="hover:bg-hover aria-[current]:bg-active text-muted aria-[current]:text-fg rounded-control min-h-target flex items-center py-1 pr-2 pl-4 text-sm aria-[current]:font-semibold"
            >
              <span className="min-w-0 wrap-anywhere">
                {name}
                {archived ? " (archiviert)" : ""}
              </span>
            </Link>
          </li>
        );
      })}
    </ul>
  );
}

/** The teamspaces of a workspace, each with its pages to fold out. */
export function TeamspaceLinks({
  workspace,
  pathname,
}: {
  workspace: NavWorkspace;
  pathname: string;
}) {
  const { open } = usePageTrees();
  if (workspace.teamspaces.length === 0) return null;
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
