"use client";

import { useTranslations } from "next-intl";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, type ReactNode } from "react";
import { pagePath } from "@/lib/auth/routes";
import type { PagePlace, PageSteps } from "@/lib/pages";
import { publicThrough } from "@/lib/shares/public-tree";
import { DragArea, DragHandle, dropZone, type DropZone } from "./drag";
import { describeEmbed, embedDropped } from "./embed/embed";
import { isOnOpenPage } from "./embed/open-page";
import { embedZone } from "./embed/words";
import { Icon } from "./icons";
import { ShortLastChange } from "./last-change";
import { NewPageButton } from "./new-page";
import { PageMenu, usePageCommands, useTell } from "./page-commands";
import { LevelRest, useLevel } from "./page-level";
import {
  INDENTED,
  INDENTED_LEVELS,
  type LevelPart,
  type TreePage,
} from "./page-tree-part";
import {
  reloadPlace,
  noteShownPage,
  revealPage,
  toggleNode,
  usePageTrees,
} from "./page-tree-store";
import { PublicMark, usePublicMarks } from "./public-mark";
import { RowSwipe } from "./swipe-row";
import { Sign } from "./symbol";

type TreeProps = {
  workspaceId: string;
  place: PagePlace;
  /** Whether the account may add, change and move pages. */
  canEdit: boolean;
  /** The pages are the content, not the way to it: taller rows, with their last change. */
  overview?: boolean;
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
  sign,
  draggable = false,
  zone,
  overview = false,
  detail,
  actions,
  rename,
}: {
  name: string;
  href: string;
  current: "page" | "true" | undefined;
  /** Null for a page without subpages. */
  fold: { open: boolean; label: string; onToggle: () => void } | null;
  /** Before the name, without a fold in its place. */
  sign?: ReactNode;
  /** Whether it is an entry of a drag list. */
  draggable?: boolean;
  /** What the row itself takes, without what lies below it. */
  zone?: DropZone;
  /** A taller row with a line above. */
  overview?: boolean;
  /** Between the name and the actions. */
  detail?: ReactNode;
  actions?: ReactNode;
  /** Takes the place of the link while the row is being renamed. */
  rename?: ReactNode;
}) {
  return (
    <div
      data-drag-row
      data-drag-card={draggable || undefined}
      {...(zone && dropZone(zone))}
      className={`group flex items-center ${overview ? "border-rule hover:bg-raise min-h-[2.625rem] border-t pointer-coarse:min-h-[3.125rem]" : "hover:bg-hover has-[[aria-current]]:bg-active rounded-control"}`}
    >
      {draggable && (
        <DragHandle className="relative -mr-3 w-6 opacity-0 group-hover:opacity-100" />
      )}
      {fold ? (
        <button
          type="button"
          aria-expanded={fold.open}
          aria-label={fold.label}
          data-drag-unfold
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
          {sign}
        </span>
      )}
      {rename ? (
        <span className="min-w-0 flex-1 py-px">{rename}</span>
      ) : (
        <Link
          href={href}
          // A level may hold hundreds of them.
          prefetch={false}
          draggable={draggable ? false : undefined}
          aria-current={current}
          data-tip={name}
          className={`in-data-app-nav:text-muted in-data-app-nav:aria-[current]:text-fg min-h-target flex min-w-0 flex-1 items-center gap-2 py-1 pr-2 text-sm ${overview ? "font-[550]" : "aria-[current]:font-semibold"}`}
        >
          {fold && sign}
          <span className="min-w-0 wrap-anywhere in-data-app-nav:truncate">
            {name}
          </span>
        </Link>
      )}
      {detail}
      {actions}
    </div>
  );
}

const ADD_IN_ROW =
  "rounded-control text-muted hover:text-fg min-h-target min-w-target flex shrink-0 items-center justify-center opacity-0 group-focus-within:opacity-100 group-hover:opacity-100 pointer-coarse:opacity-100";

/** Adds a page below the row. Stays out of sight until the row is used, except on touch. */
export function AddPageButton(
  props: Omit<Parameters<typeof NewPageButton>[0], "children" | "title">,
) {
  return (
    <NewPageButton {...props} title={props.label} className={ADD_IN_ROW}>
      <Icon name="plus" />
    </NewPageButton>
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
  const { workspaceId, place, canEdit, overview } = tree;
  const t = useTranslations("frame.tree");
  const pathname = usePathname();
  const tell = useTell();
  const open = usePageTrees().open.has(page.id);
  const isPublic = publicThrough(usePublicMarks(), {
    id: page.id,
    ancestorIds: parents.map(({ id }) => id),
    placeId: place.id,
  });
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
                label: t("subpagesOf", { title: page.title }),
                onToggle: () => toggleNode(page.id),
              }
            : null
        }
        // With a fold only one that was chosen: it says that this is a page.
        sign={
          (!page.hasChildren || page.symbol) && (
            <Sign kind="page" id={page.id} symbol={page.symbol} icon="file" />
          )
        }
        draggable={canEdit}
        // Of other pages it is the list around it that takes them.
        zone={canEdit ? embedZone(page) : undefined}
        overview={overview}
        detail={
          <>
            {isPublic && (
              <span className={overview ? "mr-3 inline-flex" : "contents"}>
                <PublicMark />
              </span>
            )}
            {overview && page.lastChange && (
              <span className="text-muted w-60 shrink-0 text-sm max-lg:hidden">
                <span className="sr-only">Zuletzt bearbeitet: </span>
                <ShortLastChange {...page.lastChange} />
              </span>
            )}
          </>
        }
        actions={
          canEdit && (
            <span
              data-drag-menu
              className="flex shrink-0 opacity-0 group-focus-within:opacity-100 group-hover:opacity-100 pointer-coarse:opacity-100"
            >
              {overview && (
                <AddPageButton
                  workspaceId={workspaceId}
                  place={place}
                  parentId={page.id}
                  label={`Unterseite in ${page.title} anlegen`}
                  onRefused={(message) => tell?.("error", message)}
                />
              )}
              <RowSwipe>
                <PageMenu
                  place={place}
                  page={page}
                  steps={steps}
                  parents={parents}
                />
              </RowSwipe>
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
  const t = useTranslations("frame.tree");
  const { items, next } = level;
  return (
    <div className={depth > 0 && depth <= INDENTED_LEVELS ? INDENTED : ""}>
      {items.length > 0 && (
        <ul
          aria-label={
            parent ? t("subpagesOf", { title: parent.title }) : t("pages.label")
          }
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
                previous: items[at - 1]?.id,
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

/**
 * Pages can be dragged to another position, page or place, which the menu offers as well, and into the
 * text of the open page, where typing "[[" does the same.
 */
function PageDragArea({
  workspaceId,
  children,
}: {
  workspaceId: string;
  children: ReactNode;
}) {
  const { move, describeMove } = usePageCommands();
  const page = (id: string) => ({ kind: "page" as const, id, workspaceId });
  return (
    <DragArea
      onDrop={(drop) =>
        isOnOpenPage(drop)
          ? void embedDropped(drop, page(drop.item))
          : move(drop)
      }
      label={(drop, point) =>
        isOnOpenPage(drop)
          ? describeEmbed(drop, page(drop.item), point)
          : describeMove(drop)
      }
    >
      {children}
    </DragArea>
  );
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
  const { overview, place } = tree;
  // Who writes in a page changes no row, so the shown levels may be older than their pages.
  useEffect(() => {
    if (overview) reloadPlace(place.id);
  }, [overview, place.id]);
  const top = <PageLevel {...tree} parents={[]} first={first} depth={0} />;
  return tree.canEdit ? (
    <PageDragArea workspaceId={tree.workspaceId}>{top}</PageDragArea>
  ) : (
    top
  );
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
  useEffect(() => noteShownPage(window.location.pathname), [pageId]);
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
