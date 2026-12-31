import type { ReactNode } from "react";
import { findPeopleAction } from "@/app/_ui/people-actions";
import { PeopleProvider } from "@/app/_ui/people-search";
import { UndoHost } from "@/app/_ui/undo";
import {
  appAddressPath,
  APPS_PATH,
  baseAppEditorPath,
  baseAppsPath,
  sharedPagesPath,
} from "@/lib/auth/routes";
import { AppFrame } from "../../workspaces/[id]/apps/[appId]/app-frame";
import { requireApp } from "../../workspaces/[id]/apps/[appId]/opened";

/** The app as the account itself uses it. No access barrier: every page checks itself. */
export default async function AppLayout({
  params,
  children,
}: {
  params: Promise<{ adresse: string }>;
  children: ReactNode;
}) {
  const {
    app,
    address,
    account,
    readOrigin,
    readEyes,
    readOnlyApps,
    isArchived,
  } = await requireApp((await params).adresse);
  const { workspaceId } = app;
  const [origin, onlyApps] = await Promise.all([readOrigin(), readOnlyApps()]);
  // Nobody else learns who has access, or that there is something to choose.
  const others = origin?.published ? await readEyes(origin.baseId) : null;
  const canEdit = origin?.published && !(await isArchived(origin.baseId));
  const leaveOnlyApps = onlyApps && onlyApps.length > 1 ? APPS_PATH : null;
  return (
    <PeopleProvider accountId={account.id} find={findPeopleAction}>
      <AppFrame
        app={app}
        pathOf={(pageId) => appAddressPath(address, pageId)}
        // Who only has the app must not learn that there is a base, and finds the app where it is shared.
        leaveTo={
          onlyApps
            ? leaveOnlyApps
            : origin
              ? baseAppsPath(workspaceId, origin.baseId)
              : sharedPagesPath(workspaceId)
        }
        // Everybody else reaches it in Qatlas One.
        account={
          onlyApps
            ? { ...account, signOutTo: appAddressPath(address) }
            : undefined
        }
        seenAs={
          others
            ? { workspaceId, appId: app.id, others, person: null }
            : undefined
        }
        editPath={canEdit ? baseAppEditorPath(workspaceId, app.id) : undefined}
        below={<UndoHost />}
      >
        {children}
      </AppFrame>
    </PeopleProvider>
  );
}
