"use client";

import { useRouter } from "next/navigation";
import { startTransition, useOptimistic } from "react";
import { Select } from "../choice";
import { Icon } from "../icons";
import { OlderButton } from "../older-button";
import { useOlder } from "../use-older";
import { historyHref, type HistoryFilter, type Sides } from "./items";

/** A version by its number. */
export type VersionOption = { id: string; name: string };
export type VersionPart = { items: VersionOption[]; next: string | null };

const NOW = "jetzt";

/** Chooses the two versions to compare. Without scripts the links of the list do. */
export function VersionChoice({
  path,
  filter,
  sides: { from, to },
  first,
  chosen,
  hasUnsaved,
  load,
}: {
  /** Of the history. */
  path: string;
  filter: HistoryFilter;
  sides: Sides;
  first: VersionPart;
  /** The two themselves, which may be older than the first part. */
  chosen: VersionOption[];
  /** Whether there is a current state that no version holds yet. */
  hasUnsaved: boolean;
  /** The versions before the one with this number. */
  load: (after: string) => Promise<VersionPart | null>;
}) {
  const router = useRouter();
  const list = useOlder(first, load);
  const [shown, show] = useOptimistic({
    from: String(from ?? ""),
    to: to === null ? NOW : String(to),
  });
  const options = [
    ...new Map([...chosen, ...list.items].map((it) => [it.id, it])).values(),
  ].sort((a, b) => Number(b.id) - Number(a.id));
  const choose = (next: typeof shown) =>
    startTransition(() => {
      show(next);
      const href = historyHref(path, filter, {
        von: next.from || null,
        bis: next.to === NOW ? null : next.to,
      });
      router.replace(href, { scroll: false });
    });
  return (
    <div className="flex flex-col gap-2 noscript:hidden">
      <div className="grid grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-end gap-2">
        <Select
          label="Ältere Fassung"
          empty={from === undefined ? "Keine" : undefined}
          options={options}
          value={shown.from}
          onChange={({ target }) => choose({ ...shown, from: target.value })}
        />
        <span className="text-muted flex min-h-9 items-center">
          <Icon name="forward" />
        </span>
        <Select
          label="Neuere Fassung"
          options={
            hasUnsaved
              ? [{ id: NOW, name: "Jetziger Stand" }, ...options]
              : options
          }
          value={shown.to}
          onChange={({ target }) => choose({ ...shown, to: target.value })}
        />
      </div>
      <OlderButton list={list}>Ältere Fassungen zur Auswahl laden</OlderButton>
    </div>
  );
}
