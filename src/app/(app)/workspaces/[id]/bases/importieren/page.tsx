import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { AppPage } from "@/app/_ui/app-page";
import { requireSession } from "@/lib/auth/page";
import { workspaceBasesPath } from "@/lib/auth/routes";
import { workspaceBases } from "../../../../own-workspaces";
import { UploadForm } from "../[baseId]/einstellungen/import/upload-form";

export const metadata: Metadata = { title: "Base importieren – Qatlas One" };

export default async function ImportBasePage({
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
      title="Base importieren"
      crumb={{ href: all, label: "Bases" }}
      back={{ href: all, label: "Zurück zu den Bases" }}
    >
      <p className="text-muted text-sm">
        Die neue Base bekommt die Tabellen aus der Datei. Vor dem Anlegen der
        Inhalte siehst du eine Vorschau.
      </p>
      <UploadForm workspaceId={id} />
    </AppPage>
  );
}
