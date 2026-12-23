"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useRef, type ReactNode } from "react";
import { newPagePath, pagePath } from "@/lib/auth/routes";
import type { PagePlace } from "@/lib/pages";
import { Button } from "./button";
import { Notice } from "./form";
import { Icon } from "./icons";
import type { LevelPart, TreePage } from "./page-tree-part";
import {
  loadMore,
  revealPage,
  showLevel,
  toggleNode,
  usePageTrees,
} from "./page-tree-store";

/** Deeper levels are not indented further, so that titles keep their room. */
const INDENTED_LEVELS = 4;
/** In pixels: with large text the indents would take the room of the titles. */
export const INDENTED = "ml-[12px]";

type TreeProps = {
  workspaceId: string;
  place: PagePlace;
  /** Whether the account may add pages. */
  canCreate: boolean;
};

/** One line of a tree: the fold, the link and what can be done there. */
export function TreeRow({
  name,
  href,
  current,
  fold,
  actions,
}: {
  name: string;
  href: string;
  current: "page" | "true" | undefined;
  /** Null for a page without subpages. */
  fold: { open: boolean; label: string; onToggle: () => void } | null;
  actions?: ReactNode;
}) {
  return (
    <div className="group hover:bg-active has-[[aria-current]]:bg-active has-[[aria-current]]:border-accent rounded-control flex items-center border-l-4 border-transparent">
      {fold ? (
        <button
          type="button"
          aria-expanded={fold.open}
          aria-label={fold.label}
          onClick={fold.onToggle}
          className="rounded-control text-muted hover:text-fg flex shrink-0 items-center justify-center"
        >
          <Icon
            name="chevron"
            className={`size-3 ${fold.open ? "" : "-rotate-90"}`}
          />
        </button>
      ) : (
        <span className="text-muted w-target flex shrink-0 justify-center">
          <Icon name="file" />
        </span>
      )}
      <Link
        href={href}
        // A level may hold hundreds of them.
        prefetch={false}
        aria-current={current}
        className="flex flex-1 items-center py-1 pr-2 text-sm aria-[current]:font-semibold"
      >
        <span className="min-w-0 wrap-anywhere">{name}</span>
      </Link>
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
      className="rounded-control text-muted hover:text-fg flex shrink-0 items-center justify-center opacity-0 group-focus-within:opacity-100 group-hover:opacity-100 pointer-coarse:opacity-100"
    >
      <Icon name="plus" />
    </Link>
  );
}

function PageNode({
  page,
  depth,
  ...tree
}: TreeProps & { page: TreePage; depth: number }) {
  const { workspaceId, place, canCreate } = tree;
  const pathname = usePathname();
  const open = usePageTrees().open.has(page.id);
  const href = pagePath(workspaceId, place, page.id);
  return (
    <li>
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
        actions={
          canCreate && (
            <AddPageLink
              href={newPagePath(workspaceId, place, page.id)}
              label={`Unterseite zu ${page.title} anlegen`}
            />
          )
        }
      />
      {page.hasChildren && open && (
        <PageLevel {...tree} parent={page} depth={depth + 1} />
      )}
    </li>
  );
}

function PageLevel({
  parent,
  first,
  depth,
  ...tree
}: TreeProps & {
  /** The page above it; null for the top pages of the place. */
  parent: TreePage | null;
  first?: LevelPart;
  depth: number;
}) {
  const { kind, id: placeId } = tree.place;
  const id = parent?.id ?? placeId;
  const level = usePageTrees().levels.get(id);
  // Only the first rendering counts: from then on the level is kept up to date here.
  const rendered = useRef(first);
  useEffect(
    () => showLevel({ kind, id: placeId }, id, rendered.current),
    [kind, placeId, id],
  );

  const items = level?.items ?? first?.items ?? [];
  const next = level ? level.next : first?.next;
  const what = parent ? "Unterseiten" : "Seiten";
  return (
    <div className={depth > 0 && depth <= INDENTED_LEVELS ? INDENTED : ""}>
      {items.length > 0 ? (
        <ul aria-label={parent ? `Unterseiten von ${parent.title}` : "Seiten"}>
          {items.map((page) => (
            <PageNode key={page.id} {...tree} page={page} depth={depth} />
          ))}
        </ul>
      ) : (
        !level?.failed && (
          <p role="status" className="text-muted px-3 py-2 text-sm">
            {next === undefined ? "Wird geladen…" : `Keine ${what}.`}
          </p>
        )
      )}
      {level?.failed && (
        <Notice tone="error">
          Die {what} ließen sich nicht laden. Prüfe die Verbindung und versuche
          es erneut.
        </Notice>
      )}
      {(level?.failed || (items.length > 0 && next)) && (
        <Button
          look="quiet"
          aria-busy={level?.busy}
          onClick={() => loadMore(id)}
          className="text-sm noscript:hidden"
        >
          {level?.busy
            ? "Wird geladen…"
            : level?.failed
              ? "Erneut laden"
              : `Weitere ${what} laden`}
          {parent && <span className="sr-only">{` (${parent.title})`}</span>}
        </Button>
      )}
    </div>
  );
}

/**
 * The pages of a place. Subpages are loaded when their page is opened, long levels part by part,
 * and changes of others appear while something follows the changes of the workspace (LivePlace,
 * FollowPages).
 */
export function PageTree({
  first,
  ...tree
}: TreeProps & {
  /** What the server rendered of the top level. */
  first?: LevelPart;
}) {
  return <PageLevel {...tree} parent={null} first={first} depth={0} />;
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
