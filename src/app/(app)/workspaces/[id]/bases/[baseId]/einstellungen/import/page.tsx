import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Steps } from "@/app/(app)/workspaces/[id]/projekte/[projectId]/einstellungen/import/steps";
import { Notice } from "@/app/_ui/form";
import { baseImportPath } from "@/lib/auth/routes";
import { listBaseImports } from "@/lib/import/bases";
import { requireBase } from "../../base";
import { STATUS_LABELS } from "./messages";
import { UploadForm } from "./upload-form";

export const metadata: Metadata = { title: "Importieren – Qatlas One" };

export default async function BaseImportPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string; baseId: string }>;
  searchParams: Promise<{ tabelle?: string | string[] }>;
}) {
  const { id, baseId } = await params;
  const { actor, base } = await requireBase(id, baseId);
  const result = await listBaseImports(actor, baseId, {
    limit: 50,
    after: null,
  });
  if (result.status !== "ok") notFound();
  const { tabelle } = await searchParams;
  const table = base.tables.find((one) => one.id === tabelle);

  return (
    <div className="flex min-w-0 flex-col gap-4">
      <h2 className="text-base font-semibold wrap-anywhere">
        {table ? `CSV importieren in „${table.name}“` : "Base importieren"}
      </h2>
      <p className="text-muted text-sm">
        Aus einer CSV-Datei wird eine Tabelle, aus einer Base im Format
        qatlas-one-base werden Tabellen mit Feldern und Verknüpfungen. Vor dem
        Anlegen siehst du eine Vorschau.
      </p>
      <Steps current="Datei" />
      {base.archived ? (
        <Notice>Diese Base ist archiviert und nimmt nichts auf.</Notice>
      ) : base.isOpen ? (
        <UploadForm
          key={table?.id ?? ""}
          workspaceId={id}
          baseId={baseId}
          tableId={table?.id}
        />
      ) : (
        <Notice>
          Diese Base ist für dich gesperrt und nimmt gerade nichts auf.
        </Notice>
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
                href={baseImportPath(id, baseId, item.id)}
                prefetch={false}
                className="min-h-target flex flex-col justify-center py-1 text-sm underline"
              >
                <span className="wrap-anywhere">
                  {item.source ?? "Ohne Namen"}
                </span>
                <span className="text-muted">
                  {STATUS_LABELS[item.status]}
                  {item.entryCount !== null && `, Einträge: ${item.entryCount}`}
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
