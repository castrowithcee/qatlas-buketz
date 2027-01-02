"use client";

import { usePathname, useSelectedLayoutSegment } from "next/navigation";
import { createContext, useContext, useState, type ReactNode } from "react";
import { placeHomePath } from "@/lib/auth/routes";
import type { PagePlace } from "@/lib/pages";
import { Button } from "./button";
import { PAGE_TREE_CLOSED_COOKIE, remember } from "./device-prefs";
import { Icon } from "./icons";
import { NewPageHere, PageCommands } from "./page-commands";
import { LoadingSpot } from "./page-loading/spot";
import { PageTree } from "./page-tree";
import type { LevelPart } from "./page-tree-part";
import { Sheet } from "./sheet";

type Panel = {
  /** Null where wide screens have the tree in the sidebar only. */
  column: { isOpen: boolean; onToggle: () => void } | null;
  onSheet: () => void;
};
const Context = createContext<Panel | null>(null);

/** Adds a top page to the place. */
export function NewPageLink({
  workspaceId,
  place,
}: {
  workspaceId: string;
  place: PagePlace;
}) {
  return (
    <NewPageHere
      workspaceId={workspaceId}
      place={place}
      label="Neue Seite anlegen"
      className="text-muted hover:text-fg hover:bg-hover rounded-control min-h-target flex items-center gap-2 px-2 text-sm"
    >
      <Icon name="plus" />
      Seite
    </NewPageHere>
  );
}

/**
 * Around the views of single pages: the page tree of the place, in a column that can be folded or on
 * a phone in a sheet, both opened with PageTreeButton. It belongs into a layout, so that the tree
 * stays while one goes from page to page. The view is a head and a body, see place-pages.tsx.
 */
export function PageTreePanel({
  workspaceId,
  place,
  canEdit,
  canShare,
  column,
  children,
}: {
  workspaceId: string;
  place: PagePlace & { name: string };
  canEdit: boolean;
  /** Whether the account may share single pages. */
  canShare: boolean;
  column: { first: LevelPart; isOpen: boolean } | null;
  children: ReactNode;
}) {
  const pathname = usePathname();
  // Not from the address, which names a task that lies beside the page.
  const isList = useSelectedLayoutSegment() === null;
  const [isOpen, setOpen] = useState(column?.isOpen ?? false);
  /** The address on which the sheet was opened. */
  const [sheetOn, setSheetOn] = useState<string | null>(null);
  if (sheetOn !== null && sheetOn !== pathname) setSheetOn(null);
  // The list of all pages is the tree itself.
  if (isList) return children;

  const tree = (first?: LevelPart) => (
    <PageCommands
      workspaceId={workspaceId}
      place={place}
      name={place.name}
      canEdit={canEdit}
      sharesFrom={canShare ? place.name : undefined}
    >
      <PageTree
        workspaceId={workspaceId}
        place={place}
        canEdit={canEdit}
        first={first}
      />
      {canEdit && <NewPageLink workspaceId={workspaceId} place={place} />}
    </PageCommands>
  );
  const panel: Panel = {
    column: column && {
      isOpen,
      onToggle: () => {
        remember(PAGE_TREE_CLOSED_COOKIE, isOpen ? "1" : "0");
        setOpen(!isOpen);
      },
    },
    onSheet: () => setSheetOn(pathname),
  };
  return (
    <Context value={panel}>
      <div
        data-flush
        // As high as the window below the head of the place.
        className="grid min-w-0 grid-cols-[auto_minmax(0,1fr)] grid-rows-[auto_1fr] md:min-h-[calc(100dvh-var(--top-bar)-8rem)] md:has-[[data-single-page]]:min-h-[calc(100dvh-var(--top-bar))]"
      >
        {column && isOpen && (
          <aside
            aria-label="Seitenbaum"
            className="border-line col-start-1 row-start-2 w-[15.75rem] max-w-[40vw] border-r max-md:hidden"
          >
            <div className="sticky top-(--top-bar) max-h-[calc(100dvh-var(--top-bar))] overflow-y-auto p-2 pb-6 *:[--top-bar:0px]">
              {tree(column.first)}
            </div>
          </aside>
        )}
        <LoadingSpot
          level="part"
          path={placeHomePath(workspaceId, place)}
          isBelow
          className="col-span-full row-start-1 row-end-3"
        />
        {children}
      </div>
      {sheetOn === pathname && (
        <Sheet
          title={place.name}
          onClose={() => setSheetOn(null)}
          footer={null}
        >
          {tree()}
        </Sheet>
      )}
    </Context>
  );
}

/** Opens and folds the page tree around it. */
export function PageTreeButton() {
  const { column, onSheet } = useContext(Context)!;
  return (
    <>
      <Button
        look="quiet"
        icon="tree"
        label="Seiten zeigen"
        aria-haspopup="dialog"
        className="md:hidden"
        onClick={onSheet}
      />
      {column && (
        <Button
          look="quiet"
          icon="tree"
          label="Seitenbaum"
          aria-expanded={column.isOpen}
          className="aria-expanded:bg-active aria-expanded:text-fg max-md:hidden"
          onClick={column.onToggle}
        />
      )}
    </>
  );
}
