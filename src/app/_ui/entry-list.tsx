"use client";

import Link from "next/link";
import { baseEntryPath } from "@/lib/auth/routes";
import type { NamedKind } from "@/lib/links/address";
import type { EntryRow } from "./linking-entries";
import { loadLinkingEntriesAction } from "./linking-entry-actions";
import { OlderButton } from "./older-button";
import { sectionClass, sectionHeading } from "./section";
import { useOlder } from "./use-older";

/** The entries of bases that link to an object. Nothing where there are none. */
export function EntryList({
  workspaceId,
  kind,
  id,
  first,
  hidden,
}: {
  workspaceId: string;
  kind: NamedKind;
  id: string;
  first: { items: EntryRow[]; next: string | null };
  hidden: number;
}) {
  const list = useOlder(first, (after) =>
    loadLinkingEntriesAction(kind, id, after),
  );
  if (list.items.length === 0 && hidden === 0) return null;
  // The field is only named where one table links through several.
  const isSeveral = ({ table, field }: EntryRow) =>
    list.items.some(
      (other) => other.table.id === table.id && other.field.id !== field.id,
    );
  return (
    <section className={sectionClass} data-entries={kind}>
      <h3 className={sectionHeading}>Einträge aus Bases</h3>
      <ul className="flex flex-col">
        {list.items.map((item) => (
          <li key={item.id} className="flex flex-wrap items-center gap-x-2">
            <span className="min-w-0 flex-1 basis-40 wrap-anywhere">
              <Link
                prefetch={false}
                href={baseEntryPath(
                  workspaceId,
                  item.base.id,
                  item.table.id,
                  item.entryId,
                )}
                className="min-h-target inline-flex items-center hover:underline"
              >
                {item.name || "Ohne Namen"}
              </Link>
            </span>
            <span className="text-muted text-[0.8125rem] wrap-anywhere">
              {item.table.name} in {item.base.name}
              {isSeveral(item) && `, Feld „${item.field.name}“`}
            </span>
          </li>
        ))}
      </ul>
      {hidden > 0 && (
        <p>
          Keine Berechtigung:{" "}
          {hidden === 1 ? "1 Verweis" : `${hidden} Verweise`}
        </p>
      )}
      <OlderButton list={list}>Weitere anzeigen</OlderButton>
    </section>
  );
}
