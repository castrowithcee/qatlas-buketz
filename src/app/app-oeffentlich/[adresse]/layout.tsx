import type { ReactNode } from "react";
import {
  AppShell,
  barPages,
} from "@/app/(base-app)/workspaces/[id]/apps/[appId]/app-shell";
import { appAddressPath, LICENSES_PATH } from "@/lib/auth/routes";
import { requirePublicApp } from "./opened";
import { PublicAppHead } from "./public-app-head";

/** A public app without an account, in the place of its sign-in. */
export default async function PublicAppLayout({
  params,
  children,
}: {
  params: Promise<{ adresse: string }>;
  children: ReactNode;
}) {
  const { name, icon, color, address, pages } = await requirePublicApp(
    (await params).adresse,
  );
  return (
    <AppShell
      head={
        <PublicAppHead
          {...{ name, icon, color }}
          pages={barPages(pages, (pageId) => appAddressPath(address, pageId))}
        />
      }
      below={
        <footer className="text-muted mx-auto flex w-full max-w-[75.25rem] flex-wrap items-center gap-x-4 pr-[calc(env(safe-area-inset-right)+1rem)] pb-[calc(env(safe-area-inset-bottom)+0.5rem)] pl-[calc(env(safe-area-inset-left)+1rem)] text-xs">
          Öffentliche App
          <a
            href={LICENSES_PATH}
            className="min-h-target inline-flex items-center underline"
          >
            Quellcode und Lizenzen
          </a>
        </footer>
      }
    >
      {children}
    </AppShell>
  );
}
