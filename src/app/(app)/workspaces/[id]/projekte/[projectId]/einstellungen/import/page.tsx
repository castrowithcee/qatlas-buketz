import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { projectImportPath, projectSettingsPath } from "@/lib/auth/routes";
import { listImportsPage } from "@/lib/import";
import { requireProject } from "../../project";
import { timeZones } from "../../aufgaben/time-zones";
import { STATUS_LABELS } from "./messages";
import { Steps } from "./steps";
import { UploadForm } from "./upload-form";

export const metadata: Metadata = { title: "Import – Buketz" };

export default async function ImportPage({
  params,
}: {
  params: Promise<{ id: string; projectId: string }>;
}) {
  const { id, projectId } = await params;
  const { actor } = await requireProject(id, projectId);
  const result = await listImportsPage(actor, projectId, {
    limit: 50,
    after: null,
  });
  if (result.status !== "ok") notFound();
  const groups = [
    ["Offene Importe", result.items.filter((i) => i.status !== "executed")],
    [
      "Abgeschlossene Importe",
      result.items.filter((i) => i.status === "executed"),
    ],
  ] as const;

  return (
    <>
      <Link
        href={projectSettingsPath(id, projectId)}
        className="min-h-target flex items-center self-start text-sm underline"
      >
        Zurück zu den Einstellungen
      </Link>
      <h2 className="text-base font-semibold">Import</h2>
      <Steps current="Datei" />
      <UploadForm
        workspaceId={id}
        projectId={projectId}
        timeZones={timeZones()}
      />
      {groups.map(
        ([heading, items]) =>
          items.length > 0 && (
            <section key={heading} className="flex flex-col gap-2">
              <h3 className="text-base font-semibold">{heading}</h3>
              <ul className="flex flex-col">
                {items.map((item) => (
                  <li key={item.id}>
                    <Link
                      href={projectImportPath(id, projectId, item.id)}
                      className="min-h-target flex flex-col justify-center text-sm underline"
                    >
                      <span className="break-all">{item.source}</span>
                      <span className="text-muted">
                        Aufgaben: {item.taskCount}, {STATUS_LABELS[item.status]}
                        , angelegt am{" "}
                        {new Date(item.createdAt).toLocaleDateString("de-DE")}
                      </span>
                    </Link>
                  </li>
                ))}
              </ul>
            </section>
          ),
      )}
    </>
  );
}
