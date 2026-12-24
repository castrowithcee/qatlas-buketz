import { cookies } from "next/headers";
import { AppFrame } from "@/app/_ui/app-frame";
import { devicePrefs } from "@/app/_ui/device-prefs";
import { getInstanceAdminStatus } from "@/lib/auth/instance-admin";
import { requireSession } from "@/lib/auth/page";
import { ownWorkspaces } from "./own-workspaces";

// Not an access barrier: a layout is not rendered again on navigation, every page checks itself.
export default async function AppLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const { user } = await requireSession();
  const [workspaces, { admin }, jar] = await Promise.all([
    ownWorkspaces(),
    getInstanceAdminStatus(user.id),
    cookies(),
  ]);
  return (
    <AppFrame
      account={{ id: user.id, name: user.name || user.email, admin }}
      prefs={devicePrefs((name) => jar.get(name)?.value)}
      workspaces={workspaces.map(
        ({
          id,
          name,
          canManageMembers,
          canManageSettings,
          canManageCatalogs,
          canCreate,
          canCreateTeamspace,
          canCreateBase,
          hasPersonal,
          personalProjects,
          projects,
          teamspaces,
          bases,
        }) => ({
          id,
          name,
          canManageMembers,
          canManageSettings,
          canManageCatalogs,
          canCreate,
          canCreateTeamspace,
          canCreateBase,
          hasPersonal,
          personalProjects,
          projects,
          teamspaces,
          bases,
        }),
      )}
    >
      {children}
    </AppFrame>
  );
}
