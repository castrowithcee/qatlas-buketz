import type { ComponentProps, ReactNode } from "react";
import { CONTENT_ID } from "@/app/_ui/content-id";
import { EdgeBack } from "@/app/_ui/edge-back";
import { RefreshOnReturn } from "@/app/_ui/refresh-on-return";
import type { OpenApp } from "@/lib/apps";
import { knownSymbol } from "@/lib/symbols/library";
import { AppHead } from "./app-head";

/** An app on its own, without the navigation of Buketz. */
export function AppFrame({
  app,
  pathOf,
  leaveTo,
  account,
  seenAs,
  editPath,
  children,
  below,
}: {
  app: Pick<OpenApp, "name" | "icon" | "color" | "pages">;
  /** The address of one of its pages. */
  pathOf: (pageId: string) => string;
  leaveTo: string | null;
  account?: ComponentProps<typeof AppHead>["account"];
  seenAs?: ComponentProps<typeof AppHead>["seenAs"];
  /** To the editor, for whoever may build the app. */
  editPath?: string;
  children: ReactNode;
  /** Behind the page. */
  below?: ReactNode;
}) {
  return (
    <div className="bg-ground flex min-h-dvh flex-col">
      <AppHead
        name={app.name}
        icon={app.icon}
        color={app.color}
        leaveTo={leaveTo}
        account={account}
        pages={app.pages.map(({ id, name, symbol }) => ({
          id,
          name,
          icon: knownSymbol(symbol ?? null),
          href: pathOf(id),
        }))}
        seenAs={seenAs}
        editPath={editPath}
      />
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
