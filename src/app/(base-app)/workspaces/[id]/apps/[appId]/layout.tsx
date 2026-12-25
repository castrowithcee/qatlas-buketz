import type { ReactNode } from "react";
import { CONTENT_ID } from "@/app/_ui/content-id";
import { EdgeBack } from "@/app/_ui/edge-back";
import { RefreshOnReturn } from "@/app/_ui/refresh-on-return";
import { UndoHost } from "@/app/_ui/undo";
import {
  baseAppPagePath,
  baseAppsPath,
  sharedPagesPath,
} from "@/lib/auth/routes";
import { knownSymbol } from "@/lib/symbols/library";
import { AppHead } from "./app-head";
import { requireApp } from "./opened";

/** An app on its own, without the navigation of Buketz. No access barrier: every page checks itself. */
export default async function AppLayout({
  params,
  children,
}: {
  params: Promise<{ id: string; appId: string }>;
  children: ReactNode;
}) {
  const { id, appId } = await params;
  const { app, readOrigin } = await requireApp(id, appId);
  const origin = await readOrigin();
  return (
    <div className="bg-ground flex min-h-dvh flex-col">
      <AppHead
        name={app.name}
        icon={app.icon}
        color={app.color}
        // Who only has the app must not learn that there is a base, and finds the app where it is shared.
        leaveTo={origin ? baseAppsPath(id, origin.baseId) : sharedPagesPath(id)}
        pages={app.pages.map((page) => ({
          id: page.id,
          name: page.name,
          icon: knownSymbol(page.symbol ?? null),
          href: baseAppPagePath(id, app.id, page.id),
        }))}
      />
      <main
        id={CONTENT_ID}
        tabIndex={-1}
        className="mx-auto flex w-full max-w-[75.25rem] min-w-0 flex-1 flex-col gap-4 pt-5 pr-[calc(env(safe-area-inset-right)+1rem)] pb-[calc(env(safe-area-inset-bottom)+2rem)] pl-[calc(env(safe-area-inset-left)+1rem)] md:pt-6"
      >
        <RefreshOnReturn>{children}</RefreshOnReturn>
      </main>
      <UndoHost />
      <EdgeBack />
    </div>
  );
}
