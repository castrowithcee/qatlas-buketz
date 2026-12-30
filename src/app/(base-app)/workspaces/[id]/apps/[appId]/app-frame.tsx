import type { ComponentProps, ReactNode } from "react";
import type { OpenApp } from "@/lib/apps";
import { AppHead } from "./app-head";
import { AppShell, barPages } from "./app-shell";

/** An app on its own, without the navigation of Qatlas One. */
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
    <AppShell
      head={
        <AppHead
          name={app.name}
          icon={app.icon}
          color={app.color}
          leaveTo={leaveTo}
          account={account}
          pages={barPages(app.pages, pathOf)}
          seenAs={seenAs}
          editPath={editPath}
        />
      }
      below={below}
    >
      {children}
    </AppShell>
  );
}
