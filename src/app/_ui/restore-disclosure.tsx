import type { ReactNode } from "react";

/** The confirmation before something is restored: it has to be opened first. */
export function RestoreDisclosure({ children }: { children: ReactNode }) {
  return (
    <details className="border-line rounded-box border px-3">
      <summary className="min-h-target cursor-pointer content-center font-medium wrap-anywhere">
        Wiederherstellen…
      </summary>
      {children}
    </details>
  );
}
