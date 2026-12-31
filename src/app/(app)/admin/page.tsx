import type { Metadata } from "next";
import { headers } from "next/headers";
import { getTimeZone } from "@/lib/accounts/time-zone";
import { accountActor } from "@/lib/auth/actor";
import { requireInstanceAdmin } from "@/lib/auth/page";
import { listAllWorkspaces } from "@/lib/workspaces";
import { AppPage } from "@/app/_ui/app-page";
import { fileSize } from "@/app/_ui/files/size";
import { DeletedWorkspaceList } from "@/app/_ui/restore-workspace";
import { deletedWorkspaces } from "../own-workspaces";
import { NewWorkspaceButton } from "./workspace-form";
import { WorkspaceTable } from "./workspace-table";

export const metadata: Metadata = { title: "Workspaces – Qatlas One" };

export default async function AdminPage() {
  const { user } = await requireInstanceAdmin();
  const overview = await listAllWorkspaces(await headers());
  const workspaces = overview.status === "ok" ? overview.workspaces : [];
  const date = new Intl.DateTimeFormat("de-DE", {
    dateStyle: "medium",
    timeZone: await getTimeZone(accountActor(user.id)),
  });
  return (
    <AppPage title="Workspaces" action={<NewWorkspaceButton />}>
      {/* The own ones, which only their owners take back. */}
      <DeletedWorkspaceList workspaces={await deletedWorkspaces()} />
      {workspaces.length === 0 ? (
        <p className="text-muted text-sm">Noch keine Workspaces.</p>
      ) : (
        <WorkspaceTable
          workspaces={workspaces.map((workspace) => ({
            id: workspace.id,
            name: workspace.name,
            owners: workspace.owners
              .map(({ name, email }) => `${name} (${email})`)
              .join(", "),
            members: workspace.members,
            size:
              workspace.bytes === null
                ? "Wird berechnet"
                : fileSize(workspace.bytes),
            deletedUntil:
              workspace.deletion &&
              date.format(new Date(workspace.deletion.until)),
          }))}
        />
      )}
    </AppPage>
  );
}
