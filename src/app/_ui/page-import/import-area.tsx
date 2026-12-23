import Link from "next/link";
import { notFound } from "next/navigation";
import { Steps } from "@/app/(app)/workspaces/[id]/projekte/[projectId]/einstellungen/import/steps";
import { Notice } from "@/app/_ui/form";
import type { Actor } from "@/lib/auth/actor";
import { pageImportPath } from "@/lib/auth/routes";
import { maxFileBytes } from "@/lib/files";
import { getPageImportRights, listPageImports } from "@/lib/import/pages";
import type { PagePlace } from "@/lib/pages";
import { STATUS_LABELS } from "./messages";
import { UploadForm } from "./upload-form";

/** The imports of pages of a project or teamspace: upload and the own imports. */
export async function ImportArea({
  actor,
  workspaceId,
  place,
  back,
}: {
  actor: Actor;
  workspaceId: string;
  place: PagePlace;
  back: string;
}) {
  const rights = await getPageImportRights(actor, place);
  const result = await listPageImports(actor, place, {
    limit: 50,
    after: null,
  });
  if (!rights || result.status !== "ok") notFound();
  return (
    <div className="flex min-w-0 flex-col gap-4">
      <Link
        href={back}
        className="min-h-target flex items-center self-start text-sm underline"
      >
        Zurück zu den Einstellungen
      </Link>
      <h2 className="text-base font-semibold">Seiten importieren</h2>
      <p className="text-muted text-sm">
        Aus Markdown-Dateien, etwa aus Obsidian oder einem Wissensordner, werden
        Seiten mit Unterseiten, Bildern und Verweisen. Vor dem Anlegen siehst du
        eine Vorschau.
      </p>
      <Steps current="Datei" />
      {rights.isArchived ? (
        <Notice>Dieser Ort ist archiviert und nimmt keine Seiten auf.</Notice>
      ) : (
        <UploadForm
          workspaceId={workspaceId}
          place={place}
          maxFileBytes={maxFileBytes()}
        />
      )}
      <section className="flex flex-col gap-2">
        <h3 className="text-base font-semibold">Meine Importe</h3>
        {result.items.length === 0 && (
          <p className="text-muted text-sm">Noch keine Importe.</p>
        )}
        <ul className="flex flex-col">
          {result.items.map((item) => (
            <li key={item.id}>
              <Link
                href={pageImportPath(workspaceId, place, item.id)}
                prefetch={false}
                className="min-h-target flex flex-col justify-center py-1 text-sm underline"
              >
                <span className="wrap-anywhere">{item.source}</span>
                <span className="text-muted">
                  {STATUS_LABELS[item.status]}
                  {item.pageCount !== null &&
                    `, Seiten: ${item.pageCount}, Dateien: ${item.fileCount}`}
                  , angelegt am{" "}
                  {new Date(item.createdAt).toLocaleDateString("de-DE")}
                </span>
              </Link>
            </li>
          ))}
        </ul>
        {result.next && (
          <p className="text-muted text-sm">
            Gezeigt werden die letzten 50 Importe.
          </p>
        )}
      </section>
    </div>
  );
}
