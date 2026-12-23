import type { ReactNode } from "react";

/** What a place without content says, with at most one way to fill it. */
export function EmptyState({
  title,
  action,
  children,
}: {
  title: string;
  action?: ReactNode;
  children: ReactNode;
}) {
  return (
    <div className="bg-raise rounded-content grid max-w-[35rem] justify-items-start gap-3 p-7">
      <h2 className="text-base font-semibold break-words">{title}</h2>
      <p className="text-muted break-words">{children}</p>
      {action}
    </div>
  );
}
