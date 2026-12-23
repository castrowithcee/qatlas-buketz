import type { ReactNode } from "react";

/** One entry in a list of versions, of pages and tasks alike. */
export function VersionCard({ children }: { children: ReactNode }) {
  return (
    <li className="border-line rounded-box flex min-w-0 flex-col gap-2 border p-3">
      {children}
    </li>
  );
}
