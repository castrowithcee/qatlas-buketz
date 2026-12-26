import type { ReactNode } from "react";
import type { AppBarPage } from "@/app/_ui/apps/app-bar";
import { CONTENT_ID } from "@/app/_ui/content-id";
import { EdgeBack } from "@/app/_ui/edge-back";
import { RefreshOnReturn } from "@/app/_ui/refresh-on-return";
import type { OpenApp } from "@/lib/apps";
import { knownSymbol } from "@/lib/symbols/library";

export const barPages = (
  pages: OpenApp["pages"],
  pathOf: (pageId: string) => string,
): AppBarPage[] =>
  pages.map(({ id, name, symbol }) => ({
    id,
    name,
    icon: knownSymbol(symbol ?? null),
    href: pathOf(id),
  }));

/** What stands around a page of an app, whoever sees it. */
export function AppShell({
  head,
  children,
  below,
}: {
  head: ReactNode;
  children: ReactNode;
  /** Behind the page. */
  below?: ReactNode;
}) {
  return (
    <div className="bg-ground flex min-h-dvh flex-col">
      {head}
      <main
        id={CONTENT_ID}
        tabIndex={-1}
        className="mx-auto flex w-full max-w-[75.25rem] min-w-0 flex-1 flex-col gap-4 pt-5 pr-[calc(env(safe-area-inset-right)+1rem)] pb-[calc(env(safe-area-inset-bottom)+2rem)] pl-[calc(env(safe-area-inset-left)+1rem)] md:pt-6"
      >
        <RefreshOnReturn>{children}</RefreshOnReturn>
      </main>
      {below}
      <EdgeBack />
    </div>
  );
}
