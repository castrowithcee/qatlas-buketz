import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { AppPage } from "@/app/_ui/app-page";
import { requireSession } from "@/lib/auth/page";
import { workspaceTeamspacesPath } from "@/lib/auth/routes";
import { workspaceTeamspaces } from "../../../../own-workspaces";
import { CreateTeamspaceForm } from "../forms";

export const metadata: Metadata = { title: "Neuer Teamspace – Qatlas One" };

export default async function NewTeamspacePage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  await requireSession();
  if (!(await workspaceTeamspaces(id))?.canCreate) notFound();
  const all = workspaceTeamspacesPath(id);
  return (
    <AppPage
      title="Neuer Teamspace"
      crumb={{ href: all, label: "Wissen" }}
      back={{ href: all, label: "Zurück zum Wissen" }}
    >
      <CreateTeamspaceForm workspaceId={id} />
    </AppPage>
  );
}
