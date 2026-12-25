import type { Metadata } from "next";
import { headers } from "next/headers";
import { requireInstanceAdmin } from "@/lib/auth/page";
import { listAllWorkspaces } from "@/lib/workspaces";
import { AppPage } from "@/app/_ui/app-page";
import { DataTable } from "@/app/_ui/data-table";
import { Sign } from "@/app/_ui/symbol";
import { NewWorkspaceButton } from "./workspace-form";

export const metadata: Metadata = { title: "Workspaces – Buketz" };

export default async function AdminPage() {
  await requireInstanceAdmin();
  const overview = await listAllWorkspaces(await headers());
  const workspaces = overview.status === "ok" ? overview.workspaces : [];
  const owners = ({ owners }: (typeof workspaces)[number]) =>
    owners.map((owner) => owner.email).join(", ");
  return (
    <AppPage title="Workspaces" action={<NewWorkspaceButton />}>
      {workspaces.length === 0 ? (
        <p className="text-muted text-sm">Noch keine Workspaces.</p>
      ) : (
        <DataTable
          label="Workspaces"
          head={{ title: "Workspace" }}
          rows={workspaces}
          name={(workspace) => workspace.name}
          icon={(workspace) => <Sign kind="workspace" id={workspace.id} />}
          subline={(workspace) => `Owner: ${owners(workspace)}`}
          columns={[
            {
              key: "owner",
              title: "Owner",
              render: (workspace) => (
                <span className="block min-w-40 break-all">
                  {owners(workspace)}
                </span>
              ),
            },
          ]}
        />
      )}
    </AppPage>
  );
}
