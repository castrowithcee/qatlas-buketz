import Link from "next/link";
import type { ReactNode } from "react";

/** Compact rows that each lead somewhere: a sign, a name with a line below and a value. */
export function LinkRows({
  label,
  rows,
}: {
  label: string;
  rows: {
    key: string;
    href: string;
    sign: ReactNode;
    name: ReactNode;
    detail?: ReactNode;
    value?: ReactNode;
  }[];
}) {
  return (
    <ul aria-label={label} className="border-rule border-b">
      {rows.map(({ key, href, sign, name, detail, value }) => (
        <li key={key} className="border-rule border-t">
          <Link
            prefetch={false}
            href={href}
            className="hover:bg-raise flex min-h-12 items-center gap-2.5 px-1 py-1.5 text-sm"
          >
            <span
              aria-hidden="true"
              className="flex w-6 shrink-0 justify-center"
            >
              {sign}
            </span>
            <span className="flex min-w-0 flex-1 flex-col wrap-anywhere">
              <span className="font-[550]">{name}</span>
              {detail && <span className="text-muted">{detail}</span>}
            </span>
            {value !== undefined && (
              <span className="text-muted tabular-nums">{value}</span>
            )}
          </Link>
        </li>
      ))}
    </ul>
  );
}
