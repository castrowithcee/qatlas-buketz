import { AppFrame } from "@/app/_ui/app-frame";
import { ownWorkspaces } from "./own-workspaces";

// Not an access barrier: a layout is not rendered again on navigation, every page checks itself.
export default async function AppLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const workspaces = await ownWorkspaces();
  return (
    <AppFrame
      workspaces={workspaces.map(({ id, name, projects, teamspaces }) => ({
        id,
        name,
        projects,
        teamspaces,
      }))}
    >
      {children}
    </AppFrame>
  );
}
