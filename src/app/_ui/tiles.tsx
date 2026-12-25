import type { ReactNode } from "react";

/** A few numbers side by side, each with what it counts and one line more. */
export function Tiles({
  items,
}: {
  items: { label: string; value: ReactNode; note: ReactNode }[];
}) {
  return (
    <dl className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,9rem),1fr))] gap-2.5">
      {items.map(({ label, value, note }) => (
        <div
          key={label}
          className="bg-raise rounded-content flex min-w-0 flex-col px-4 py-3.5 break-words"
        >
          {/* The term comes first for screen readers, the number first for the eye. */}
          <dt className="order-2">{label}</dt>
          <dd className="order-1 text-[1.375rem] leading-8 font-[650] tabular-nums">
            {value}
          </dd>
          <dd className="text-muted order-3 text-[0.8125rem]">{note}</dd>
        </div>
      ))}
    </dl>
  );
}
