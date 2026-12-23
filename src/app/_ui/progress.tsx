/** How much is done, as text; the bar before it is decoration. */
export function Progress({
  done,
  total,
  empty,
}: {
  done: number;
  total: number;
  /** Said when there is nothing to do. */
  empty: string;
}) {
  if (total === 0)
    return <span className="text-muted md:whitespace-nowrap">{empty}</span>;
  return (
    <span className="inline-flex max-w-full flex-wrap items-center gap-x-2 tabular-nums md:flex-nowrap md:whitespace-nowrap">
      <span
        aria-hidden="true"
        className="bg-active h-1.5 w-18 shrink-0 overflow-hidden rounded-full"
      >
        <span
          className="bg-accent block h-full"
          style={{ width: `${(done / total) * 100}%` }}
        />
      </span>
      <span>
        {done} von {total}
        <span className="sr-only"> erledigt</span>
      </span>
    </span>
  );
}
