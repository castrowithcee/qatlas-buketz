import Link from "next/link";
import { useState } from "react";
import type { AppEditorOptions } from "@/lib/apps";
import { MAX_PAGES, type AppPage } from "@/lib/apps/format";
import { knownSymbol } from "@/lib/symbols/library";
import { Button } from "../button";
import { DragArea, DragHandle } from "../drag";
import { Icon } from "../icons";
import { Menu, type MenuItem } from "../menu";
import { LibraryIcon } from "../symbol";
import { NewPageSheet } from "./new-page-sheet";

/** The pages of the app, to open, add, order, rename and delete. */
export function PageList({
  pages,
  currentId,
  baseId,
  tables,
  isReadOnly,
  pathOf,
  onOpen,
  onAdd,
  onMove,
  onRename,
  onRemove,
}: {
  pages: readonly AppPage[];
  currentId: string | undefined;
  baseId: string;
  tables: AppEditorOptions["tables"];
  isReadOnly: boolean;
  pathOf: (pageId: string) => string;
  onOpen: (pageId: string) => void;
  onAdd: (page: AppPage) => void;
  onMove: (pageId: string, to: number) => void;
  onRename: (pageId: string) => void;
  onRemove: (pageId: string) => void;
}) {
  const [isAdding, setAdding] = useState(false);
  const isFull = pages.length >= MAX_PAGES;
  const items = (at: number): MenuItem[] => [
    { id: "rename", label: "Umbenennen", icon: "edit" },
    { id: "up", label: "Nach oben", icon: "up", disabled: at === 0 },
    {
      ...{ id: "down", label: "Nach unten", icon: "down" },
      disabled: at === pages.length - 1,
    },
    {
      ...{ id: "remove", label: "Seite löschen", icon: "trash" },
      ...{ danger: true, separated: true },
    },
  ];
  return (
    <nav aria-label="Seiten">
      <h2 className="mb-2 text-[0.8125rem] font-semibold">Seiten</h2>
      <DragArea
        onDrop={({ item, after }) => {
          // Counted without the page that is moved.
          const others = pages.filter(({ id }) => id !== item);
          onMove(item, others.findIndex(({ id }) => id === after) + 1);
        }}
      >
        <ul data-drag-list="pages" className="flex flex-col gap-0.5">
          {pages.map(({ id, name, symbol }, at) => {
            const icon = knownSymbol(symbol ?? null);
            return (
              <li key={id} data-drag-item={id}>
                <div data-drag-row className="flex min-w-0 items-center">
                  {!isReadOnly && <DragHandle className="w-5" />}
                  <Link
                    href={pathOf(id)}
                    prefetch={false}
                    draggable={false}
                    aria-current={id === currentId ? "page" : undefined}
                    onNavigate={(event) => {
                      event.preventDefault();
                      onOpen(id);
                    }}
                    className="text-muted hover:bg-hover hover:text-fg aria-[current]:bg-active aria-[current]:text-fg rounded-control flex min-h-9 min-w-0 flex-1 items-center gap-2 px-2 text-sm aria-[current]:font-semibold pointer-coarse:min-h-11"
                  >
                    {icon ? <LibraryIcon name={icon} /> : <Icon name="page" />}
                    <span className="min-w-0 wrap-anywhere">{name}</span>
                  </Link>
                  {!isReadOnly && (
                    <span data-drag-menu data-page-menu={id}>
                      <Menu
                        label={`Aktionen für Seite „${name}“`}
                        look="quiet"
                        items={items(at)}
                        onSelect={(action) => {
                          if (action === "rename") onRename(id);
                          else if (action === "remove") onRemove(id);
                          else onMove(id, at + (action === "up" ? -1 : 1));
                        }}
                      />
                    </span>
                  )}
                </div>
              </li>
            );
          })}
        </ul>
      </DragArea>
      {!isReadOnly && (
        <>
          <Button
            look="quiet"
            icon="plus"
            aria-haspopup="dialog"
            aria-disabled={isFull || undefined}
            aria-describedby={isFull ? "app-editor-pages-full" : undefined}
            onClick={() => !isFull && setAdding(true)}
          >
            Seite anlegen
          </Button>
          {isFull && (
            <p id="app-editor-pages-full" className="text-muted text-xs">
              {`Eine App hat höchstens ${MAX_PAGES} Seiten.`}
            </p>
          )}
        </>
      )}
      {isAdding && (
        <NewPageSheet
          {...{ baseId, tables }}
          onClose={() => setAdding(false)}
          onAdd={(page) => {
            setAdding(false);
            onAdd(page);
          }}
        />
      )}
    </nav>
  );
}
