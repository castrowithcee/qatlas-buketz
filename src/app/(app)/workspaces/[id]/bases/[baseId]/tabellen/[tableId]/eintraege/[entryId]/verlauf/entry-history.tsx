"use client";

import { useEffect, useRef } from "react";
import { Avatar } from "@/app/_ui/actor";
import { dayName, timeOf } from "@/app/_ui/history/history-list";
import { OlderButton } from "@/app/_ui/older-button";
import { useOlder } from "@/app/_ui/use-older";
import type { BaseEntryHistoryChange, BaseEntryRef } from "@/lib/bases";
import { olderEntryHistoryAction } from "../../../../../verlauf/actions";
import { ChangeFields } from "../../../../../verlauf/change-fields";
import { whoActed } from "../../../../../verlauf/text";

const KINDS = {
  created: "hat den Eintrag angelegt",
  changed: "hat den Eintrag geändert",
  deleted: "hat den Eintrag gelöscht",
  restored: "hat den Eintrag zurückgeholt",
  discarded: "hat den Eintrag angelegt und wieder gelöscht",
} as const;

const identified = (items: BaseEntryHistoryChange[]) =>
  items.map((change) => ({ id: change.operationId, change }));

/** One row for each operation on the entry, the last one first. */
export function EntryHistory({
  entry,
  first,
  now,
}: {
  entry: BaseEntryRef;
  first: { items: BaseEntryHistoryChange[]; next: string | null };
  now: string;
}) {
  const list = useOlder(
    { items: identified(first.items), next: first.next },
    async (after) => {
      const page = await olderEntryHistoryAction(entry, after);
      return page && { items: identified(page.items), next: page.next };
    },
  );
  const root = useRef<HTMLDivElement>(null);
  const before = useRef<number | null>(null);
  useEffect(() => {
    if (before.current === null || list.items.length <= before.current) return;
    root
      .current!.querySelectorAll<HTMLElement>("[data-operation]")
      [before.current]?.focus();
    before.current = null;
  }, [list.items]);

  const days: { name: string; rows: BaseEntryHistoryChange[] }[] = [];
  for (const { change } of list.items) {
    const name = dayName(change.at, now);
    if (days.at(-1)?.name === name) days.at(-1)!.rows.push(change);
    else days.push({ name, rows: [change] });
  }
  return (
    <div ref={root} className="flex flex-col gap-4">
      {days.length === 0 && (
        <p className="text-muted">Noch ist nichts passiert.</p>
      )}
      {days.map(({ name, rows }) => (
        <section key={name} aria-label={name}>
          <h3 className="pb-1 text-sm font-[650]">{name}</h3>
          <ol>
            {rows.map((change) => {
              const { actor, kind } = change.line;
              return (
                <li
                  key={change.operationId}
                  data-operation
                  tabIndex={-1}
                  className="border-rule grid grid-cols-[1.375rem_minmax(0,1fr)] gap-x-3 border-t py-3"
                >
                  <Avatar
                    name={actor.account?.name ?? "?"}
                    id={actor.account?.id}
                    agent={actor.type === "agent"}
                  />
                  <div className="flex min-w-0 flex-col gap-1 text-sm wrap-anywhere">
                    <p>
                      <span className="font-semibold">{whoActed(actor)}</span>{" "}
                      {KINDS[change.kind]}
                      {kind === "import" && " (Import)"}
                      {kind === "conversion" && " (Umwandlung)"}
                      {kind === "undo" && " (Zurücknehmen)"}
                    </p>
                    <p className="text-muted text-[0.8125rem]">
                      <time dateTime={change.at}>{timeOf(change.at)}</time>
                    </p>
                    <ChangeFields baseId={entry.baseId} change={change} />
                  </div>
                </li>
              );
            })}
          </ol>
        </section>
      ))}
      <OlderButton
        list={{
          ...list,
          loadOlder: () => {
            before.current = list.items.length;
            void list.loadOlder();
          },
        }}
      >
        Ältere Einträge laden
      </OlderButton>
    </div>
  );
}
