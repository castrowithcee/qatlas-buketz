import Link from "next/link";
import { buttonClass } from "@/app/_ui/button";
import type { SkippedEntries } from "@/lib/import/pages";
import { linkText, noteText, type Unit } from "./messages";

/** Small parts that the preview and the result share. */

export function Totals({ rows }: { rows: [string, number][] }) {
  return (
    <dl className="grid grid-cols-1 gap-x-4 gap-y-1 text-sm sm:grid-cols-2">
      {rows.map(([label, value]) => (
        <div key={label} className="flex justify-between gap-2">
          <dt>{label}</dt>
          <dd className="font-semibold">{value}</dd>
        </div>
      ))}
    </dl>
  );
}

export function Filters({
  label,
  filters,
  shown,
  href,
}: {
  label: string;
  filters: [string, string][];
  shown: string;
  href: (filter: string) => string;
}) {
  return (
    <nav aria-label={label} className="flex flex-wrap gap-2">
      {filters.map(([id, name]) => (
        <Link
          key={id}
          href={href(id)}
          scroll={false}
          prefetch={false}
          aria-current={id === shown ? "true" : undefined}
          className={`${buttonClass(id === shown ? "primary" : "secondary")} text-sm`}
        >
          {name}
        </Link>
      ))}
    </nav>
  );
}

export function More({ href, children }: { href: string; children: string }) {
  return (
    <Link
      href={href}
      scroll={false}
      prefetch={false}
      className={`${buttonClass()} self-start text-sm`}
    >
      {children}
    </Link>
  );
}

/** Notes and links without a target of one entry, folded away. */
export function Findings({
  notes,
  noteCount,
  links,
  linkCount,
  unit,
}: {
  notes: { code: string; line: number }[];
  noteCount: number;
  links: Parameters<typeof linkText>[0][];
  linkCount: number;
  unit: Unit;
}) {
  const list = (title: string, items: string[], total: number) =>
    total > 0 && (
      <details>
        <summary className="min-h-target flex items-center underline">
          {title}: {total}
        </summary>
        <ul className="flex flex-col gap-1 [overflow-wrap:anywhere]">
          {items.map((text, n) => (
            <li key={n}>{text}</li>
          ))}
        </ul>
        {total > items.length && (
          <p className="text-muted">
            Gezeigt werden die ersten {items.length}.
          </p>
        )}
      </details>
    );
  return (
    <>
      {list(
        "Links ohne Ziel",
        links.map((link) => linkText(link, unit)),
        linkCount,
      )}
      {list(
        "Hinweise",
        notes.map((note) => noteText(note, unit)),
        noteCount,
      )}
    </>
  );
}

const PATHS_SHOWN = 100;

/** What was left out while reading, so that nothing goes unmentioned. */
export function Skipped({ skipped }: { skipped: SkippedEntries | null }) {
  if (!skipped) return null;
  const { macos, hidden, system, duplicates, duplicateCount } = skipped;
  if (macos + hidden + system + duplicateCount === 0) return null;
  return (
    <section className="flex flex-col gap-1 text-sm">
      <h4 className="font-semibold">Übersprungen</h4>
      <ul>
        {hidden > 0 && <li>Versteckte Dateien und Ordner: {hidden}</li>}
        {macos > 0 && <li>Zusätze von macOS: {macos}</li>}
        {system > 0 && <li>Systemdateien: {system}</li>}
        {duplicateCount > 0 && (
          <li>Doppelte Pfade, der erste zählt: {duplicateCount}</li>
        )}
      </ul>
      {duplicates.length > 0 && (
        <details>
          <summary className="min-h-target flex items-center underline">
            Doppelte Pfade anzeigen
          </summary>
          <ul className="[overflow-wrap:anywhere]">
            {duplicates.slice(0, PATHS_SHOWN).map((path) => (
              <li key={path}>{path}</li>
            ))}
          </ul>
          {duplicateCount > duplicates.length && (
            <p className="text-muted">
              Gezeigt werden die ersten {duplicates.length}.
            </p>
          )}
        </details>
      )}
    </section>
  );
}
