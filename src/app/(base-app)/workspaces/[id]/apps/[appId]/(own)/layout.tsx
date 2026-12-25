import type { ReactNode } from "react";
import { UndoHost } from "@/app/_ui/undo";
import {
  baseAppEditorPath,
  baseAppPagePath,
  baseAppsPath,
  sharedPagesPath,
} from "@/lib/auth/routes";
import { AppFrame } from "../app-frame";
import { requireApp } from "../opened";

/** The app as the account itself uses it. No access barrier: every page checks itself. */
export default async function AppLayout({
  params,
  children,
}: {
  params: Promise<{ id: string; appId: string }>;
  children: ReactNode;
}) {
  const { id, appId } = await params;
  const { app, readOrigin, readPeople, isArchived } = await requireApp(
    id,
    appId,
  );
  const origin = await readOrigin();
  // Nobody else learns who has access, or that there is something to choose.
  const people = origin?.published ? await readPeople() : [];
  const canEdit = origin?.published && !(await isArchived(origin.baseId));
  return (
    <AppFrame
      app={app}
      pathOf={(pageId) => baseAppPagePath(id, app.id, pageId)}
      // Who only has the app must not learn that there is a base, and finds the app where it is shared.
      leaveTo={origin ? baseAppsPath(id, origin.baseId) : sharedPagesPath(id)}
      seenAs={
        people.length > 0
          ? { workspaceId: id, appId: app.id, people, personId: null }
          : undefined
      }
      editPath={canEdit ? baseAppEditorPath(id, app.id) : undefined}
      below={<UndoHost />}
    >
      {children}
    </AppFrame>
  );
}
