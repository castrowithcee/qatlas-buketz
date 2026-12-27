import Link from "next/link";
import type { ReactNode } from "react";

/** A few numbers side by side, each with what it counts and one line more. */
export function Tiles({
  items,
}: {
  items: {
    label: string;
    value: ReactNode;
    note: ReactNode;
    /** The list behind the number; the whole tile leads there. */
    href?: string;
    /** Takes a whole row on a phone. */
    wide?: boolean;
  }[];
}) {
  return (
    <dl className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,9rem),1fr))] gap-2.5">
      {items.map(({ label, value, note, href, wide }) => (
        <div
          key={label}
          className={`bg-raise rounded-content flex min-w-0 flex-col px-4 py-3.5 break-words ${href ? "hover:bg-hover relative" : ""} ${wide ? "max-md:col-span-full" : ""}`}
        >
          {/* The term comes first for screen readers, the number first for the eye. */}
          <dt className="order-2">{label}</dt>
          <dd className="order-1 text-[1.375rem] leading-8 font-[650] tabular-nums">
            {href ? (
              <Link href={href} className="after:absolute after:inset-0">
                {value}
                <span className="sr-only"> {label}</span>
              </Link>
            ) : (
              value
            )}
          </dd>
          <dd className="text-muted order-3 text-[0.8125rem]">{note}</dd>
        </div>
      ))}
    </dl>
  );
}
