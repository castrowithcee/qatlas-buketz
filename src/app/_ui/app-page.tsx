import type { ComponentProps, ReactNode } from "react";
import { PageHeader } from "./page-header";

/**
 * A page inside the app frame. The pages before the sign-in use `Shell`. Content marked `data-wide`
 * gets the whole width.
 */
export function AppPage({
  children,
  ...header
}: ComponentProps<typeof PageHeader> & { children: ReactNode }) {
  return (
    <main className="mx-auto flex w-full max-w-2xl flex-col gap-6 p-4 has-[[data-wide]]:max-w-none md:p-6">
      <PageHeader {...header} />
      {children}
    </main>
  );
}
