import type { Metadata } from "next";
import { headers } from "next/headers";
import { getTimeZone } from "@/lib/accounts/time-zone";
import { accountActor } from "@/lib/auth/actor";
import { requireInstanceAdmin } from "@/lib/auth/page";
import { listAllWorkspaces } from "@/lib/workspaces";
import { AppPage } from "@/app/_ui/app-page";
import { DataTable } from "@/app/_ui/data-table";
import { DeletedWorkspaceList } from "@/app/_ui/restore-workspace";
import { Sign } from "@/app/_ui/symbol";
import { deletedWorkspaces } from "../own-workspaces";
import { NewWorkspaceButton } from "./workspace-form";

export const metadata: Metadata = { title: "Workspaces – Buketz" };

export default async function AdminPage() {
  const { user } = await requireInstanceAdmin();
  const overview = await listAllWorkspaces(await headers());
  const workspaces = overview.status === "ok" ? overview.workspaces : [];
  const date = new Intl.DateTimeFormat("de-DE", {
    dateStyle: "medium",
    timeZone: await getTimeZone(accountActor(user.id)),
  });
  const state = ({ deletion }: (typeof workspaces)[number]) =>
    deletion
      ? `Gelöscht, endgültig am ${date.format(new Date(deletion.until))}`
      : "Aktiv";
  const owners = ({ owners }: (typeof workspaces)[number]) =>
    owners.map((owner) => owner.email).join(", ");
  return (
    <AppPage title="Workspaces" action={<NewWorkspaceButton />}>
      {/* The own ones, which only their owners take back. */}
      <DeletedWorkspaceList workspaces={await deletedWorkspaces()} />
      {workspaces.length === 0 ? (
        <p className="text-muted text-sm">Noch keine Workspaces.</p>
      ) : (
        <DataTable
          label="Workspaces"
          head={{ title: "Workspace" }}
          rows={workspaces}
          name={(workspace) => workspace.name}
          icon={(workspace) => <Sign kind="workspace" id={workspace.id} />}
          subline={(workspace) =>
            workspace.deletion
              ? `${state(workspace)}. Owner: ${owners(workspace)}`
              : `Owner: ${owners(workspace)}`
          }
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
            { key: "state", title: "Zustand", render: state },
          ]}
        />
      )}
    </AppPage>
  );
}
