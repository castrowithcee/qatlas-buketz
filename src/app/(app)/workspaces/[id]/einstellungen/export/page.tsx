import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { requireSession } from "@/lib/auth/page";
import { AppPage } from "@/app/_ui/app-page";
import { buttonClass } from "@/app/_ui/button";
import { workspaceProjects } from "../../../../own-workspaces";

export const metadata: Metadata = { title: "Export – Buketz" };

export default async function WorkspaceExportPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  await requireSession();
  // Null without a membership: the page does not exist for this account.
  const data = await workspaceProjects(id);
  if (!data) notFound();
  const base = `/api/v1/workspaces/${id}/export`;

  return (
    <AppPage title={`Export: ${data.workspaceName}`}>
      <section className="flex flex-col items-start gap-3">
        <p className="text-muted text-sm">
          Enthalten ist alles, was du selbst lesen darfst. Nicht enthalten sind
          der Papierkorb, der Verlauf von Bases, persönliche Bereiche und
          Projekte, Teamspaces oder Bases, auf die du keinen Zugriff hast. Wie
          viele Projekte, Teamspaces und Bases dir verborgen sind, steht im
          Export. Je Konto läuft nur ein Export gleichzeitig.
        </p>
        {/* Plain links to the API, which takes the session cookie. */}
        <a href={base} download className={buttonClass()}>
          JSON herunterladen
        </a>
        <a href={`${base}/archive`} download className={buttonClass()}>
          ZIP mit Dateien herunterladen
        </a>
      </section>
    </AppPage>
  );
}
