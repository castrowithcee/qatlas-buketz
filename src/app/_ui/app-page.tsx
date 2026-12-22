import type { ReactNode } from "react";

/**
 * A page inside the app frame. The pages before the sign-in use `Shell`. Content marked `data-wide`
 * gets the whole width.
 */
export function AppPage({
  title,
  children,
}: {
  title: string;
  children: ReactNode;
}) {
  return (
    <main className="mx-auto flex w-full max-w-2xl flex-col gap-6 p-4 has-[[data-wide]]:max-w-none md:p-8">
      <h1 className="text-2xl font-semibold break-words">{title}</h1>
      {children}
    </main>
  );
}
