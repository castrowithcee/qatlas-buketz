import { Icon } from "../icons";
import type { GapNote } from "./gap-notes";

/** For whoever manages the base alone, folded so that the app looks as it does for everybody else. */
export function GapList({ notes }: { notes: GapNote[] }) {
  if (notes.length === 0) return null;
  return (
    <details className="bg-notice-soft text-notice rounded-content px-3 text-sm">
      <summary className="min-h-target flex cursor-pointer flex-wrap items-center gap-2 py-1 font-semibold pointer-coarse:min-h-11 [&::-webkit-details-marker]:hidden">
        <Icon name="warning" className="size-4 shrink-0" />
        <span className="min-w-0 wrap-anywhere">
          {notes.length === 1
            ? "An einer Stelle der App fehlt etwas"
            : `An ${notes.length} Stellen der App fehlt etwas`}
        </span>
        <span className="font-normal">Nur für Verwalter sichtbar</span>
      </summary>
      <ul className="flex list-disc flex-col gap-1 pb-3 pl-8">
        {notes.map(({ page, block, reason }) => (
          <li key={`${page} ${block} ${reason}`} className="wrap-anywhere">
            {`${page === null ? "Anmeldeseite" : `Seite „${page}“`}${block ? `, ${block}` : ""}: ${reason}`}
          </li>
        ))}
      </ul>
    </details>
  );
}
