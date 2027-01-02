"use client";

import { useTranslations } from "next-intl";
import Link from "next/link";
import { useState } from "react";
import {
  basePath,
  baseTablePath,
  pagePath,
  projectPath,
  sharedPagesPath,
  teamspacePath,
} from "@/lib/auth/routes";
import { DragArea, DragHandle, dropZone } from "./drag";
import { Icon } from "./icons";
import { Notice } from "./form";
import { Filtered } from "./list-filter";
import { FollowPages } from "./live-place";
import { currentPlace, within, type NavWorkspace } from "./nav-entries";
import { PageCommands } from "./page-commands";
import { AddPageButton, PageTree, TreeRow } from "./page-tree";
import { INDENTED } from "./page-tree-part";
import { toggleNode, usePageTrees } from "./page-tree-store";
import { PersonalMark } from "./personal-head";
import { PublicMark, usePublicMarks } from "./public-mark";
import {
  AddFirst,
  AddPlace,
  RowMenu,
  type RowActions,
} from "./sidebar-actions";
import { Sign } from "./symbol";
import { tableItems } from "./table-menu";

export function ProjectLinks({
  workspace,
  pathname,
  rows,
}: {
  workspace: NavWorkspace;
  pathname: string;
  rows: RowActions;
}) {
  const t = useTranslations("frame");
  // An archived project is listed only while it is open, so that it can be recognised.
  const projects = workspace.projects.filter(
    (project) =>
      !project.archived ||
      within(pathname, projectPath(workspace.id, project.id)),
  );
  if (projects.length === 0) {
    return workspace.canCreate ? (
      <AddFirst onClick={() => void rows.create("project")}>
        {t("list.firstProject")}
      </AddFirst>
    ) : (
      <p className="text-muted px-2 text-sm">{t("list.noProjects")}</p>
    );
  }
  return (
    <Filtered
      title={t("nav.projects.title")}
      rows={projects}
      keep={({ id }) => !!rows.field("project", id)}
    >
      {(shown) => (
        <ul aria-label={workspace.name}>
          {shown.map((project) => {
            const href = projectPath(workspace.id, project.id);
            const label = project.archived
              ? t("list.archived", { name: project.name })
              : project.name;
            const rename = rows.field("project", project.id);
            return (
              <li
                key={project.id}
                {...(project.canEdit &&
                  dropZone({ ...project, kind: "project" }))}
                className="group hover:bg-hover has-[[aria-current]]:bg-active rounded-control flex items-center pl-4"
              >
                {rename ? (
                  <span className="min-w-0 flex-1 py-px">{rename}</span>
                ) : (
                  <Link
                    prefetch={false}
                    href={href}
                    aria-current={currentPlace(pathname, href)}
                    data-tip={label}
                    className="text-muted aria-[current]:text-fg min-h-target flex min-w-0 flex-1 items-center gap-2 py-1 pr-2 text-sm aria-[current]:font-semibold"
                  >
                    <Sign kind="project" id={project.id} />
                    <span className="min-w-0 truncate">{label}</span>
                  </Link>
                )}
                {rows.projectMenu(project)}
              </li>
            );
          })}
        </ul>
      )}
    </Filtered>
  );
}

/** The way to the pages and apps that are shared with the account, in line with the teamspaces below. */
function SharedPagesLink({
  workspaceId,
  pathname,
}: {
  workspaceId: string;
  pathname: string;
}) {
  const t = useTranslations("frame");
  const href = sharedPagesPath(workspaceId);
  return (
    <Link
      href={href}
      aria-current={currentPlace(pathname, href)}
      className="hover:bg-hover text-muted aria-[current]:bg-active aria-[current]:text-fg rounded-control min-h-target flex items-center py-1 pr-2 text-sm aria-[current]:font-semibold"
    >
      <span className="flex w-[32px] shrink-0 justify-center pointer-coarse:w-[44px]">
        <Icon name="share" />
      </span>
      <span className="min-w-0 truncate">{t("list.sharedWithMe")}</span>
    </Link>
  );
}

/** The teamspaces of a workspace, each with its pages to fold out, after what is shared alone. */
export function TeamspaceLinks({
  workspace,
  pathname,
  rows,
}: {
  workspace: NavWorkspace;
  pathname: string;
  rows: RowActions;
}) {
  const t = useTranslations("frame");
  const { open } = usePageTrees();
  const marks = usePublicMarks();
  /** Why the teamspace took no new page. */
  const [refused, setRefused] = useState<{
    id: string;
    message: string;
  } | null>(null);
  const shared = workspace.hasShared && (
    <SharedPagesLink workspaceId={workspace.id} pathname={pathname} />
  );
  if (workspace.teamspaces.length === 0) {
    return (
      <>
        {shared}
        {workspace.canCreateTeamspace && (
          <AddFirst onClick={() => void rows.create("teamspace")}>
            {t("list.firstTeamspace")}
          </AddFirst>
        )}
      </>
    );
  }
  const isUnfolded = workspace.teamspaces.some(({ id }) => open.has(id));
  return (
    <>
      {isUnfolded && <FollowPages workspaceId={workspace.id} />}
      {shared}
      <Filtered
        title={t("nav.knowledge.title")}
        rows={workspace.teamspaces}
        keep={({ id }) => !!rows.field("teamspace", id)}
      >
        {(shown) => (
          <ul aria-label={t("list.knowledgeIn", { name: workspace.name })}>
            {shown.map((teamspace) => {
              const { id, name, canEdit, canManage } = teamspace;
              const place = { kind: "teamspace", id } as const;
              const href = teamspacePath(workspace.id, id);
              // In the open tree the page itself is marked.
              const onPage =
                open.has(id) &&
                pathname.startsWith(pagePath(workspace.id, place, ""));
              return (
                <li key={id} {...(canEdit && dropZone({ ...place, name }))}>
                  <TreeRow
                    name={name}
                    href={href}
                    sign={<Sign kind="teamspace" id={id} />}
                    current={onPage ? undefined : currentPlace(pathname, href)}
                    fold={{
                      open: open.has(id),
                      label: t("list.pagesOf", { name }),
                      onToggle: () => toggleNode(id),
                    }}
                    rename={rows.field("teamspace", id)}
                    detail={marks.teamspaces.includes(id) && <PublicMark />}
                    actions={
                      <>
                        {rows.teamspaceMenu(teamspace)}
                        {canEdit && (
                          <AddPageButton
                            workspaceId={workspace.id}
                            place={place}
                            label={t("list.addPageIn", { name })}
                            onRefused={(message) => setRefused({ id, message })}
                          />
                        )}
                      </>
                    }
                  />
                  {refused?.id === id && (
                    <Notice tone="error">{refused.message}</Notice>
                  )}
                  {open.has(id) && (
                    <PageCommands
                      workspaceId={workspace.id}
                      place={place}
                      canEdit={canEdit}
                      sharesFrom={canManage ? name : undefined}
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
        )}
      </Filtered>
    </>
  );
}

/** The bases of a workspace, each with its tables to fold out. */
export function BaseLinks({
  workspace,
  pathname,
  rows,
}: {
  workspace: NavWorkspace;
  pathname: string;
  rows: RowActions;
}) {
  const t = useTranslations("frame");
  const { open } = usePageTrees();
  const { tables: tableActions } = rows;
  const menu = useTranslations("frame.menu");
  if (workspace.bases.length === 0) {
    return workspace.canCreateBase ? (
      <AddFirst onClick={() => void rows.create("base")}>
        {t("list.firstBase")}
      </AddFirst>
    ) : null;
  }
  return (
    <Filtered
      title={t("nav.bases.title")}
      rows={workspace.bases}
      keep={({ id }) => !!rows.field("base", id)}
    >
      {(shown) => (
        <ul aria-label={t("list.basesIn", { name: workspace.name })}>
          {shown.map((base) => {
            const { id, name, tables, personal } = base;
            const changesTables = base.canManage && base.canEdit;
            const href = basePath(workspace.id, id);
            // In the open list the table itself is marked.
            const onTable =
              open.has(id) &&
              tables.some(
                (table) =>
                  pathname === baseTablePath(workspace.id, id, table.id),
              );
            return (
              <li key={id}>
                <TreeRow
                  name={name}
                  href={href}
                  sign={<Sign kind="base" id={id} />}
                  current={onTable ? undefined : currentPlace(pathname, href)}
                  fold={{
                    open: open.has(id),
                    label: t("list.tablesOf", { name }),
                    onToggle: () => toggleNode(id),
                  }}
                  rename={rows.field("base", id)}
                  detail={personal && <PersonalMark {...personal} />}
                  actions={
                    <>
                      {rows.baseMenu(base)}
                      {changesTables && (
                        <AddPlace
                          label={t("list.addTableIn", { name })}
                          onClick={() => {
                            if (!open.has(id)) toggleNode(id);
                            void tableActions.create(id);
                          }}
                        />
                      )}
                    </>
                  }
                />
                {open.has(id) && (
                  <DragArea
                    onDrop={({ item, after }) => {
                      const table = tables.find((entry) => entry.id === item);
                      if (table) tableActions.move(id, table, after);
                    }}
                  >
                    <ul
                      aria-label={t("list.tablesOf", { name })}
                      data-drag-list={id}
                      className={INDENTED}
                    >
                      {tables.map((table, index) => {
                        const to = baseTablePath(workspace.id, id, table.id);
                        const rename = tableActions.field(table.id);
                        return (
                          <li
                            key={table.id}
                            data-drag-item={
                              changesTables ? table.id : undefined
                            }
                            className="group hover:bg-hover has-[[aria-current]]:bg-active rounded-control flex items-center"
                          >
                            {changesTables && (
                              <DragHandle className="relative -mr-1 w-5 opacity-0 group-hover:opacity-100" />
                            )}
                            {rename ? (
                              <span className="min-w-0 flex-1 py-px">
                                {rename}
                              </span>
                            ) : (
                              <Link
                                prefetch={false}
                                href={to}
                                draggable={false}
                                aria-current={currentPlace(pathname, to)}
                                data-tip={table.name}
                                className="text-muted aria-[current]:text-fg min-h-target flex min-w-0 flex-1 items-center px-2 py-1 text-sm aria-[current]:font-semibold"
                              >
                                <span className="min-w-0 truncate">
                                  {table.name}
                                </span>
                              </Link>
                            )}
                            {changesTables && (
                              <span data-drag-menu className="flex shrink-0">
                                <RowMenu
                                  name={t("list.table", { name: table.name })}
                                  items={tableItems(
                                    index,
                                    tables.length,
                                    [],
                                    menu,
                                  )}
                                  onSelect={(command) =>
                                    tableActions.select(id, table, command)
                                  }
                                />
                              </span>
                            )}
                          </li>
                        );
                      })}
                    </ul>
                  </DragArea>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </Filtered>
  );
}
