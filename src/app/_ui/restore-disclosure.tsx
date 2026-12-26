import type { ReactNode } from "react";

/** The confirmation before something is restored: it has to be opened first. */
export function RestoreDisclosure({
  label,
  children,
}: {
  /** What is restored. */
  label: string;
  children: ReactNode;
}) {
  return (
    <details className="border-line rounded-box border px-3">
      <summary className="min-h-target cursor-pointer content-center font-medium wrap-anywhere">
        {label} wiederherstellen…
      </summary>
      {children}
    </details>
  );
}
