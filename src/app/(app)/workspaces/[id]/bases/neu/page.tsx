import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { AppPage } from "@/app/_ui/app-page";
import { requireSession } from "@/lib/auth/page";
import { workspaceBasesPath } from "@/lib/auth/routes";
import { workspaceBases } from "../../../../own-workspaces";
import { CreateBaseForm } from "../forms";

export const metadata: Metadata = { title: "Neue Base – Qatlas One" };

export default async function NewBasePage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  await requireSession();
  if (!(await workspaceBases(id))?.canCreate) notFound();
  const all = workspaceBasesPath(id);
  return (
    <AppPage
      title="Neue Base"
      crumb={{ href: all, label: "Bases" }}
      back={{ href: all, label: "Zurück zu den Bases" }}
    >
      <CreateBaseForm workspaceId={id} />
    </AppPage>
  );
}
