import type { Metadata } from "next";
import { requireSession } from "@/lib/auth/page";
import { AppPage } from "@/app/_ui/app-page";
import { ownWorkspaces } from "./own-workspaces";
import { WorkspaceOverview } from "./workspace-overview";

export const metadata: Metadata = { title: "Projekte – Buketz" };

export default async function HomePage() {
  await requireSession();
  return (
    <AppPage title="Projekte">
      <WorkspaceOverview workspaces={await ownWorkspaces()} />
    </AppPage>
  );
}
