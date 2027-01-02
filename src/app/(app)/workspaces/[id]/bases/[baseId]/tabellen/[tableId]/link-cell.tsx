"use client";

import Link from "next/link";
import { useEffect, useState, type KeyboardEvent } from "react";
import { Button } from "@/app/_ui/button";
import { Chip } from "@/app/_ui/chip";
import { propertyName, propertyRow } from "@/app/_ui/property";
import type { BaseEntry, LinkedTargets } from "@/lib/bases";
import { cellId } from "./cell-editor";
import { EntryValue } from "./entry-value";
import { loadLinksAction } from "./link-actions";
import { hiddenText } from "./links-sheet";
import { useSource } from "./source";
import type { EntryField } from "./types";

/**
 * The value of a link field. In the table it opens the window of the choice, on the entry itself
 * its chips lead to the targets and a button opens the window.
 */
export function LinkCell({
  entry,
  field,
  labelled = false,
  within,
  onOpen,
}: {
  entry: BaseEntry;
  field: EntryField;
  labelled?: boolean;
  within?: string;
  onOpen: (window: {
    entry: BaseEntry;
    fieldId: string;
    at: string;
    typed?: string;
  }) => void;
}) {
  const { canEdit, people } = useSource();
  const at = cellId(entry.id, field.id, within);
  const open = (typed?: string) =>
    onOpen({ entry, fieldId: field.id, at, typed });
  const value = (
    <EntryValue field={field} entry={entry} people={people} short={!labelled} />
  );
  if (labelled) {
    return (
      <div className={`${propertyRow} grid`}>
        <span className={propertyName}>{field.name}</span>
        <div className="flex min-w-0 items-start gap-1">
          <div className="min-w-0 flex-1">
            <Targets entry={entry} field={field} fallback={value} />
          </div>
          {canEdit && (
            <Button
              look="quiet"
              icon="edit"
              label={`${field.name} ändern`}
              data-cell={at}
              aria-haspopup="dialog"
              onClick={() => open()}
            />
          )}
        </div>
      </div>
    );
  }
  return (
    <button
      type="button"
      data-cell={at}
      data-tip={`${field.name} ändern`}
      aria-description={`${field.name} ändern`}
      aria-haspopup="dialog"
      onClick={() => open()}
      onKeyDown={(event: KeyboardEvent) => {
        const { key, ctrlKey, metaKey, altKey } = event;
        if (key.length !== 1 || key === " " || ctrlKey || metaKey || altKey) {
          return;
        }
        event.preventDefault();
        open(key);
      }}
      className="hover:bg-active rounded-control min-h-target -mx-1 flex w-[calc(100%+0.5rem)] shrink-0 items-center px-1 text-left focus-visible:-outline-offset-2"
    >
      <span className="min-w-0">{value}</span>
    </button>
  );
}

/** Chips that lead to the targets, all of them; `fallback` while they are loaded. */
function Targets({
  entry,
  field,
  fallback,
}: {
  entry: BaseEntry;
  field: EntryField;
  fallback: React.ReactNode;
}) {
  const { place } = useSource();
  const [held, setHeld] = useState<(LinkedTargets & { of: string }) | null>(
    null,
  );
  const { workspaceId, baseId, tableId } = place;
  const of = `${entry.id}:${entry.version}`;
  const isEmpty =
    !entry.values[field.id] && !(entry.links?.[field.id]?.hidden ?? 0);
  useEffect(() => {
    if (isEmpty) return;
    let gone = false;
    void loadLinksAction(
      { workspaceId, baseId, tableId, fieldId: field.id },
      entry.id,
    )
      .then((answer) => {
        if (!gone && answer.status === "ok") setHeld({ ...answer, of });
      })
      // What the entry itself names stays.
      .catch(() => {});
    return () => {
      gone = true;
    };
  }, [isEmpty, of, entry.id, field.id, workspaceId, baseId, tableId]);
  if (isEmpty || held?.of !== of) return fallback;
  return (
    <ul className="flex max-h-72 flex-wrap items-center gap-1 overflow-y-auto">
      {held.targets.map(({ id, name, href }) => {
        const chip = <Chip>{name ?? "Ohne Namen"}</Chip>;
        return (
          <li key={id} className="max-w-full">
            {href ? (
              <Link
                prefetch={false}
                href={href}
                className="min-h-target min-w-target rounded-control inline-flex max-w-full items-center wrap-anywhere underline"
              >
                {chip}
              </Link>
            ) : (
              chip
            )}
          </li>
        );
      })}
      {held.hidden > 0 && (
        <li>
          <Chip>{hiddenText(held.hidden)}</Chip>
        </li>
      )}
    </ul>
  );
}
