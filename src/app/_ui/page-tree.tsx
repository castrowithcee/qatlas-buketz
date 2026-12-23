"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, type ReactNode } from "react";
import { pagePath } from "@/lib/auth/routes";
import type { PagePlace, PageSteps } from "@/lib/pages";
import { DragArea, DragHandle } from "./drag";
import { Icon } from "./icons";
import { PageMenu, usePageCommands } from "./page-commands";
import { LevelRest, useLevel } from "./page-level";
import {
  INDENTED,
  INDENTED_LEVELS,
  type LevelPart,
  type TreePage,
} from "./page-tree-part";
import { revealPage, toggleNode, usePageTrees } from "./page-tree-store";

type TreeProps = {
  workspaceId: string;
  place: PagePlace;
  /** Whether the account may add, change and move pages. */
  canEdit: boolean;
};

/**
 * One line of a tree: the fold, the link and what can be done there. Widths are in pixels, for the
 * same reason as the indents.
 */
export function TreeRow({
  name,
  href,
  current,
  fold,
  draggable = false,
  actions,
  rename,
}: {
  name: string;
  href: string;
  current: "page" | "true" | undefined;
  /** Null for a page without subpages. */
  fold: { open: boolean; label: string; onToggle: () => void } | null;
  /** Whether it is an entry of a drag list. */
  draggable?: boolean;
  actions?: ReactNode;
  /** Takes the place of the link while the row is being renamed. */
  rename?: ReactNode;
}) {
  return (
    <div
      data-drag-row
      className="group hover:bg-hover has-[[aria-current]]:bg-active rounded-control flex items-center"
    >
      {/* A finger finds no room for it in the sidebar and uses the menu there. */}
      {draggable && (
        <DragHandle className="relative -mr-3 w-6 opacity-0 group-hover:opacity-100 pointer-coarse:mr-0 pointer-coarse:w-[44px] pointer-coarse:opacity-100 pointer-coarse:in-data-app-nav:hidden" />
      )}
      {fold ? (
        <button
          type="button"
          aria-expanded={fold.open}
          aria-label={fold.label}
          onClick={fold.onToggle}
          className="rounded-control text-muted hover:text-fg min-h-target flex min-w-[32px] shrink-0 items-center justify-center pointer-coarse:min-w-[44px]"
        >
          <Icon
            name="chevron"
            className={`size-3 ${fold.open ? "" : "-rotate-90"}`}
          />
        </button>
      ) : (
        <span className="text-muted flex w-[32px] shrink-0 justify-center pointer-coarse:w-[44px]">
          <Icon name="file" />
        </span>
      )}
      {rename ? (
        <span className="min-w-0 flex-1 py-px">{rename}</span>
      ) : (
        <Link
          href={href}
          // A level may hold hundreds of them.
          prefetch={false}
          aria-current={current}
          title={name}
          className="in-data-app-nav:text-muted in-data-app-nav:aria-[current]:text-fg min-h-target flex min-w-0 flex-1 items-center py-1 pr-2 text-sm aria-[current]:font-semibold"
        >
          <span className="min-w-0 wrap-anywhere in-data-app-nav:truncate">
            {name}
          </span>
        </Link>
      )}
      {actions}
    </div>
  );
}

/** Leads to the form for a new page. Stays out of sight until the row is used, except on touch. */
export function AddPageLink({ href, label }: { href: string; label: string }) {
  return (
    <Link
      href={href}
      prefetch={false}
      aria-label={label}
      title={label}
      className="rounded-control text-muted hover:text-fg min-h-target min-w-target flex shrink-0 items-center justify-center opacity-0 group-focus-within:opacity-100 group-hover:opacity-100 pointer-coarse:opacity-100"
    >
      <Icon name="plus" />
    </Link>
  );
}

function PageNode({
  page,
  steps,
  parents,
  depth,
  ...tree
}: TreeProps & {
  page: TreePage;
  steps: PageSteps;
  /** The pages it lies under, the top one first. */
  parents: TreePage[];
  depth: number;
}) {
  const { workspaceId, place, canEdit } = tree;
  const pathname = usePathname();
  const open = usePageTrees().open.has(page.id);
  const href = pagePath(workspaceId, place, page.id);
  return (
    <li data-drag-item={canEdit ? page.id : undefined}>
      <TreeRow
        name={page.title}
        href={href}
        current={pathname === href ? "page" : undefined}
        fold={
          page.hasChildren
            ? {
                open,
                label: `Unterseiten von ${page.title}`,
                onToggle: () => toggleNode(page.id),
              }
            : null
        }
        draggable={canEdit}
        actions={
          canEdit && (
            <span className="shrink-0 opacity-0 group-focus-within:opacity-100 group-hover:opacity-100 pointer-coarse:opacity-100">
              <PageMenu page={page} steps={steps} parent={parents.at(-1)} />
            </span>
          )
        }
      />
      {page.hasChildren && open && (
        <PageLevel {...tree} parents={[...parents, page]} depth={depth + 1} />
      )}
    </li>
  );
}

function PageLevel({
  parents,
  first,
  depth,
  ...tree
}: TreeProps & {
  /** The pages above it, the top one first; none for the top pages of the place. */
  parents: TreePage[];
  first?: LevelPart;
  depth: number;
}) {
  const parent = parents.at(-1) ?? null;
  const id = parent?.id ?? tree.place.id;
  const level = useLevel(tree.place, parent?.id ?? null, first);
  const { items, next } = level;
  return (
    <div className={depth > 0 && depth <= INDENTED_LEVELS ? INDENTED : ""}>
      {items.length > 0 && (
        <ul
          aria-label={parent ? `Unterseiten von ${parent.title}` : "Seiten"}
          data-drag-list={id}
          data-drag-nest
          data-drag-more={next ? "" : undefined}
        >
          {items.map((page, at) => (
            <PageNode
              key={page.id}
              {...tree}
              page={page}
              steps={{
                up: at === 0 ? undefined : (items[at - 2]?.id ?? null),
                down: items[at + 1]?.id,
              }}
              parents={parents}
              depth={depth}
            />
          ))}
        </ul>
      )}
      <LevelRest id={id} level={level} parent={parent} />
    </div>
  );
}

/** Pages can be dragged to another position or into another page. The menu offers the same. */
function PageDragArea({ children }: { children: ReactNode }) {
  const { move } = usePageCommands();
  return <DragArea onDrop={move}>{children}</DragArea>;
}

/**
 * The pages of a place. Subpages are loaded when their page is opened, long levels part by part,
 * and changes of others appear while something follows the changes of the workspace (LivePlace,
 * FollowPages). Whoever may edit needs PageCommands around it.
 */
export function PageTree({
  first,
  ...tree
}: TreeProps & {
  /** What the server rendered of the top level. */
  first?: LevelPart;
}) {
  const top = <PageLevel {...tree} parents={[]} first={first} depth={0} />;
  return tree.canEdit ? <PageDragArea>{top}</PageDragArea> : top;
}

/** On the view of a page: the trees of its place open down to it. */
export function RevealPage({
  place: { kind, id: placeId },
  ancestors,
  pageId,
}: {
  place: PagePlace;
  ancestors: string[];
  pageId: string;
}) {
  const way = ancestors.join();
  useEffect(
    () =>
      revealPage(
        { kind, id: placeId },
        way === "" ? [] : way.split(","),
        pageId,
      ),
    [kind, placeId, way, pageId],
  );
  return null;
}
