"use client";

import Link from "next/link";
import { useLayoutEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { Button, buttonClass } from "@/app/_ui/button";
import { DataTable } from "@/app/_ui/data-table";
import { EmptyState } from "@/app/_ui/empty-state";
import { Menu } from "@/app/_ui/menu";
import type { BaseEntry } from "@/lib/bases";
import { useCellKeys } from "../../../../projekte/[projectId]/tabelle/use-cell-keys";
import { useOfferMainAction } from "../../main-action";
import { EntrySheet } from "./entry-sheet";
import { entryName, entryPreview } from "./entry-text";
import { NewEntry } from "./new-entry";
import { SourceContext, type EntrySource } from "./source";
import { ENTRIES_PER_PAGE } from "./types";
import { ValueCell, ValueHost } from "./value-host";

// The same as `max-md`.
const PHONE = "(width < 48rem)";

/** The entries of a table, one column per field. A phone has a line for each that opens a sheet. */
export function EntryTable({
  source,
  more,
}: {
  source: EntrySource;
  /** The address with one more page, or that there are more than are shown at once. */
  more: { href: string } | { limit: number } | null;
}) {
  const { fields, entries, people, canEdit } = source;
  const [first, ...others] = fields;
  const [adding, setAdding] = useState(false);
  /** As it was opened, for a new one that is not among the entries. */
  const [opened, setOpened] = useState<BaseEntry | null>(null);
  const region = useRef<HTMLDivElement>(null);
  const keys = useCellKeys(region, { singleStop: true });
  // At once, because phones open the keyboard only while the tap is handled.
  const add = () => flushSync(() => setAdding(true));
  useOfferMainAction(canEdit ? "Eintrag" : null, add);

  // The row of a new entry comes with the refresh, which may be later than the answer.
  const awaited = useRef<string | null>(null);
  useLayoutEffect(() => {
    const id = awaited.current;
    if (id === null || !entries.some((entry) => entry.id === id)) return;
    awaited.current = null;
    keys.focus(`${id}:${first!.id}`);
  });

  function created(entry: BaseEntry) {
    setAdding(false);
    const isBeyond =
      more !== null ||
      (entries.length > 0 && entries.length % ENTRIES_PER_PAGE === 0);
    // Beyond the shown pages it would not be seen, and a phone has only the sheet for its values.
    if (isBeyond || window.matchMedia(PHONE).matches) setOpened(entry);
    else awaited.current = entry.id;
  }

  const open = entries.find(({ id }) => id === opened?.id) ?? opened;
  const newEntry = canEdit && adding && (
    <NewEntry onCreated={created} onClose={() => setAdding(false)} />
  );
  const nameOf = (entry: BaseEntry) => entryName(entry, fields, people);
  return (
    <SourceContext value={source}>
      <section
        data-wide
        aria-label="Einträge"
        className="flex min-w-0 flex-col gap-2"
      >
        <ValueHost isQuiet={open !== null} focus={keys.focus}>
          {/* Also around the empty state: the keys look for the region after every render. */}
          <div ref={region} tabIndex={-1} {...keys.region}>
            {entries.length === 0 && !newEntry ? (
              <EmptyState
                title="Noch keine Einträge"
                action={
                  canEdit && (
                    <Button icon="plus" onClick={add}>
                      Eintrag anlegen
                    </Button>
                  )
                }
              >
                Ein Eintrag ist eine Zeile dieser Tabelle, etwa ein Gerät oder
                ein Kunde.
              </EmptyState>
            ) : (
              <DataTable
                label="Einträge"
                head={{ title: first!.name, hint: first!.description }}
                columns={others.map((field) => ({
                  key: field.id,
                  title: field.name,
                  hint: field.description,
                  render: (entry: BaseEntry) => (
                    <ValueCell entry={entry} field={field} />
                  ),
                }))}
                name={nameOf}
                subline={(entry) => entryPreview(entry, fields, people)}
                renderName={(entry, usual) => (
                  <>
                    <button
                      type="button"
                      aria-haspopup="dialog"
                      onClick={() => setOpened(entry)}
                      className="min-h-target w-full text-left md:hidden"
                    >
                      {usual}
                    </button>
                    <div className="text-fg min-w-40 font-[550] max-md:hidden">
                      <ValueCell entry={entry} field={first!} />
                    </div>
                  </>
                )}
                menu={(entry) => (
                  <Menu
                    label={`Aktionen für ${nameOf(entry)}`}
                    look="quiet"
                    items={[
                      { id: "open", label: "Eintrag öffnen", icon: "eye" },
                    ]}
                    onSelect={() => setOpened(entry)}
                  />
                )}
                groups={[
                  {
                    key: "all",
                    rows: entries,
                    footer: (more || canEdit) && (
                      <div className="flex max-w-[min(36rem,100cqw)] flex-col items-start gap-2 md:sticky md:left-0 md:w-max md:pl-2">
                        {more &&
                          ("href" in more ? (
                            <Link
                              href={more.href}
                              replace
                              scroll={false}
                              className={buttonClass()}
                            >
                              Weitere laden
                            </Link>
                          ) : (
                            <p>
                              {`Hier stehen die ersten ${more.limit.toLocaleString("de-DE")} Einträge.`}
                            </p>
                          ))}
                        {newEntry ||
                          (canEdit && (
                            <Button look="quiet" icon="plus" onClick={add}>
                              Eintrag
                            </Button>
                          ))}
                      </div>
                    ),
                  },
                ]}
              />
            )}
          </div>
        </ValueHost>
        {open && (
          <EntrySheet
            key={open.id}
            entry={open}
            onClose={() => setOpened(null)}
          />
        )}
      </section>
    </SourceContext>
  );
}
