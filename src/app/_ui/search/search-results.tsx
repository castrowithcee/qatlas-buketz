"use client";

import { useEffect, useRef, useState, type ReactNode, type Ref } from "react";
import { OlderButton } from "../older-button";
import { useOlder } from "../use-older";
import { HitPreview, HitRow, type ShownHit } from "./hit";
import { PersonPreview, PersonRow } from "./person-hit";
import { isPerson, type AnyHit } from "./shown-person";
import { useRestore, type TrashActions } from "./restore";

export type HitPage = {
  items: AnyHit[];
  /** Where the next page starts, null on the last one. */
  next: string | null;
};

/**
 * The hits of one search with the preview of the chosen one. The caller gives every search its own
 * key: more hits that arrive for an earlier one are then those of a list that is gone.
 */
export function SearchResults({
  ref,
  first,
  load,
  today,
  withWorkspace,
  heading,
  empty,
  trashActions,
}: {
  /** Of the list, where each hit has `data-hit`. */
  ref: Ref<HTMLUListElement>;
  first: HitPage;
  load: (after: string) => Promise<HitPage | null>;
  today: string;
  withWorkspace: boolean;
  /** What stands above the hits. */
  heading: ReactNode;
  /** In place of the list when there are none. */
  empty: ReactNode;
  trashActions: TrashActions;
}) {
  const list = useOlder(first, load);
  const box = useRef<HTMLDivElement>(null);
  const trash = useRestore(
    trashActions,
    list.items.filter((hit): hit is ShownHit => !isPerson(hit)),
    box,
  );
  // They come first, or are all there is.
  const items: AnyHit[] = [...list.items.filter(isPerson), ...trash.items];
  const [chosen, setChosen] = useState<string>();
  const selected = items.find(({ id }) => id === chosen) ?? items[0];

  // The button for more goes with the last page, so the focus moves on to what it brought.
  const focusFrom = useRef<number>(undefined);
  useEffect(() => {
    if (list.busy || focusFrom.current === undefined) return;
    box.current
      ?.querySelectorAll<HTMLElement>("[data-hit]")
      [focusFrom.current]?.focus();
    focusFrom.current = undefined;
  }, [list.busy]);

  const shown = { today, withWorkspace };
  return (
    <div className="@container flex flex-1 flex-col">
      <div className="grid flex-1 @min-[58rem]:grid-cols-[minmax(0,1fr)_22.5rem]">
        <div ref={box} className="flex min-w-0 flex-col gap-2 p-2 pb-8 md:px-4">
          {trash.notice}
          {heading && selected && (
            <p className="text-muted px-2 pt-1 text-[0.8125rem]">{heading}</p>
          )}
          {selected ? (
            <ul ref={ref} aria-label="Treffer">
              {items.map((hit) => {
                const row = {
                  selected: hit === selected,
                  onSelect: () => setChosen(hit.id),
                };
                return isPerson(hit) ? (
                  <PersonRow
                    key={hit.id}
                    hit={hit}
                    withWorkspace={withWorkspace}
                    {...row}
                  />
                ) : (
                  <HitRow
                    key={hit.id}
                    hit={hit}
                    {...shown}
                    {...row}
                    actions={trash.actionsOf(hit, "row")}
                  />
                );
              })}
            </ul>
          ) : (
            <div className="px-2 py-4">{empty}</div>
          )}
          <div className="px-2">
            <OlderButton
              list={{
                ...list,
                loadOlder: () => {
                  focusFrom.current = items.length;
                  void list.loadOlder();
                },
              }}
            >
              Weitere Treffer laden
            </OlderButton>
          </div>
        </div>
        <aside
          aria-label="Vorschau"
          className="border-line hidden border-l @min-[58rem]:block"
        >
          {selected && (
            <div className="sticky top-[calc(var(--top-bar)+var(--search-head))] max-h-[calc(100dvh-var(--top-bar)-var(--search-head))] overflow-y-auto p-6">
              {isPerson(selected) ? (
                <PersonPreview
                  person={selected.person}
                  withWorkspace={withWorkspace}
                />
              ) : (
                <HitPreview
                  hit={selected}
                  {...shown}
                  actions={trash.actionsOf(selected, "preview")}
                />
              )}
            </div>
          )}
        </aside>
      </div>
      {trash.sheet}
    </div>
  );
}
