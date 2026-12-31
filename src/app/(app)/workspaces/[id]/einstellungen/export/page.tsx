import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { requireSession } from "@/lib/auth/page";
import { AppPage } from "@/app/_ui/app-page";
import { buttonClass } from "@/app/_ui/button";
import { Icon } from "@/app/_ui/icons";
import { SettingsList, SettingsRow } from "@/app/_ui/settings-list";
import { workspaceProjects } from "../../../../own-workspaces";

export const metadata: Metadata = { title: "Export – Qatlas One" };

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
    <AppPage title="Export">
      <section className="flex flex-col gap-3">
        <p className="text-muted text-sm">
          Enthalten ist alles, was du selbst lesen darfst, auch die Channels des
          Chats. Nicht enthalten sind der Papierkorb, der Verlauf von Bases,
          persönliche Bereiche und Projekte, Teamspaces, Bases oder Channels,
          auf die du keinen Zugriff hast. Wie viele davon dir verborgen sind,
          steht im Export. Direktnachrichten sind nie enthalten. Deine eigenen
          bekommst du mit dem Export deines persönlichen Bereichs. Je Konto
          läuft nur ein Export gleichzeitig.
        </p>
        <SettingsList label="Formate">
          <SettingsRow
            title="JSON"
            action={<Download href={base} label="JSON herunterladen" />}
          >
            <p>Inhalte ohne Dateien</p>
          </SettingsRow>
          <SettingsRow
            title="ZIP mit Dateien"
            action={
              <Download
                href={`${base}/archive`}
                label="ZIP mit Dateien herunterladen"
              />
            }
          >
            <p>Inhalte samt Dateien, Channels auch als Markdown</p>
          </SettingsRow>
        </SettingsList>
      </section>
    </AppPage>
  );
}

/** A plain link to the API, which takes the session cookie. */
function Download({ href, label }: { href: string; label: string }) {
  return (
    <a href={href} download aria-label={label} className={buttonClass()}>
      <Icon name="download" />
      Herunterladen
    </a>
  );
}
