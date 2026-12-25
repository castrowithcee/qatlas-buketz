import type { Metadata } from "next";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { AppPage } from "@/app/_ui/app-page";
import { devicePrefs, lastWorkspace } from "@/app/_ui/device-prefs";
import { EmptyState } from "@/app/_ui/empty-state";
import { DeletedWorkspaceList } from "@/app/_ui/restore-workspace";
import { listOnlyApps } from "@/lib/apps";
import { requireSession } from "@/lib/auth/page";
import { appAddressPath, APPS_PATH } from "@/lib/auth/routes";
import { workspaceHome } from "@/app/_ui/nav-entries";
import {
  currentActor,
  deletedWorkspaces,
  ownWorkspaces,
} from "./own-workspaces";

export const metadata: Metadata = { title: "Projekte – Buketz" };

/** Leads to the workspace the frame would choose, and whoever has nothing but apps to these. */
export default async function HomePage() {
  await requireSession();
  const actor = await currentActor();
  const [onlyApps, deleted] = await Promise.all([
    actor && listOnlyApps(actor),
    deletedWorkspaces(),
  ]);
  // An owner takes a workspace back here, also one who otherwise has nothing but apps.
  if (onlyApps?.[0] && deleted.length === 0) {
    redirect(
      onlyApps.length === 1 ? appAddressPath(onlyApps[0].address) : APPS_PATH,
    );
  }
  const [workspaces, jar] = await Promise.all([ownWorkspaces(), cookies()]);
  const { workspaceId } = devicePrefs((name) => jar.get(name)?.value);
  const workspace = lastWorkspace(workspaces, workspaceId);
  if (workspace) redirect(workspaceHome(workspace));
  return (
    <AppPage title="Projekte">
      <EmptyState title="Noch kein Workspace">
        Du bist noch in keinem Workspace. Ein Admin eines Workspace kann dich
        hinzufügen.
      </EmptyState>
      <DeletedWorkspaceList workspaces={deleted} />
    </AppPage>
  );
}
