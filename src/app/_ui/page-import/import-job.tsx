import Link from "next/link";
import { notFound } from "next/navigation";
import { AutoRefresh } from "@/app/(app)/workspaces/[id]/projekte/[projectId]/einstellungen/import/[importId]/auto-refresh";
import {
  Steps,
  type Step,
} from "@/app/(app)/workspaces/[id]/projekte/[projectId]/einstellungen/import/steps";
import { DEFAULT_TIME_ZONE } from "@/app/(app)/workspaces/[id]/projekte/[projectId]/aufgaben/values";
import { Notice } from "@/app/_ui/form";
import type { Actor } from "@/lib/auth/actor";
import { pageImportPath } from "@/lib/auth/routes";
import {
  getPageImport,
  getPageImportRights,
  listPageTypes,
  type PageImport,
} from "@/lib/import/pages";
import { getPageCreation, getPageView, type PagePlace } from "@/lib/pages";
import { DiscardForm, MappingForm, RetryForm, type JobRef } from "./forms";
import { ERROR_TEXTS, RETRYABLE, sourceName, STATUS_LABELS } from "./messages";
import { Skipped } from "./parts";
import { PreviewSection } from "./preview-section";
import { ResultSection } from "./result-section";

const STEP: Record<PageImport["status"], Step> = {
  uploading: "Datei",
  reading: "Datei",
  read: "Zuordnung",
  previewing: "Vorschau",
  previewed: "Vorschau",
  failed: "Vorschau",
  executing: "Ergebnis",
  executed: "Ergebnis",
};

export async function ImportJob({
  actor,
  workspaceId,
  place,
  importId,
  query,
}: {
  actor: Actor;
  workspaceId: string;
  place: PagePlace;
  importId: string;
  query: Record<string, string | string[] | undefined>;
}) {
  const [rights, job] = await Promise.all([
    getPageImportRights(actor, place),
    getPageImport(actor, importId),
  ]);
  const own = place.kind === "project" ? job?.projectId : job?.teamspaceId;
  if (!rights || !job || own !== place.id) notFound();
  const at: JobRef = {
    workspaceId,
    place,
    importId: job.id,
    version: job.version,
    path: pageImportPath(workspaceId, place, job.id),
  };
  const one = (name: string) => {
    const value = query[name];
    return typeof value === "string" ? value : null;
  };
  const executed =
    job.status === "executing" ||
    job.status === "executed" ||
    (job.status === "failed" && job.execution !== null);
  const isRead = job.pageCount !== null;
  const needsTypes = isRead && !executed;
  const pageTypes = needsTypes
    ? ((await getPageCreation(actor, place))?.types ?? [])
    : [];

  return (
    <div className="flex min-w-0 flex-col gap-4">
      <Link
        href={pageImportPath(workspaceId, place)}
        className="min-h-target flex items-center self-start text-sm underline"
      >
        Zurück zu den Importen
      </Link>
      <h2 className="text-base font-semibold wrap-anywhere">
        Import: {sourceName(job)}
      </h2>
      <Steps current={executed ? "Ergebnis" : STEP[job.status]} />
      <p className="text-muted text-sm">
        {isRead && `Seiten: ${job.pageCount}, Dateien: ${job.fileCount}. `}
        {STATUS_LABELS[job.status]}.
      </p>
      {rights.isArchived && job.status !== "executed" && (
        <Notice>
          Dieser Ort ist archiviert. Er nimmt gerade keine Seiten auf.
        </Notice>
      )}
      {(job.status === "reading" ||
        job.status === "previewing" ||
        job.status === "executing") && <AutoRefresh />}
      {(job.status === "reading" || job.status === "previewing") && (
        <>
          <Notice>
            {job.status === "reading"
              ? "Die Dateien werden gelesen. Danach geht es von selbst weiter."
              : "Die Vorschau wird berechnet. Sie erscheint hier von selbst."}
          </Notice>
          <details>
            <summary className="min-h-target flex items-center text-sm underline">
              Es geht nicht voran?
            </summary>
            <RetryForm
              {...at}
              step={job.status === "reading" ? "reading" : "preview"}
              label="Erneut anfordern"
            />
          </details>
        </>
      )}
      {job.status === "uploading" && (
        <>
          <Notice>
            Das Hochladen wurde nicht abgeschlossen. Verwirf den Import und lade
            die Sammlung neu hoch.
          </Notice>
          {job.uploaded.files > 0 && (
            <>
              <p className="text-sm">
                Angekommen sind bisher {job.uploaded.files} Inhalte. Sicher
                vollständig ist das nicht.
              </p>
              <RetryForm
                {...at}
                step="reading"
                label="Nur das Angekommene lesen"
              />
            </>
          )}
        </>
      )}
      {job.status === "failed" && !executed && (
        <>
          <Notice tone="error">
            {job.errorCode ? ERROR_TEXTS[job.errorCode] : ERROR_TEXTS.internal}
          </Notice>
          {job.errorCode && RETRYABLE.includes(job.errorCode) ? (
            <RetryForm
              {...at}
              step={isRead ? "preview" : "reading"}
              label="Erneut versuchen"
            />
          ) : (
            <Link
              href={pageImportPath(workspaceId, place)}
              className="min-h-target flex items-center self-start text-sm underline"
            >
              Neu hochladen
            </Link>
          )}
        </>
      )}
      {job.status === "previewed" && (
        <PreviewSection
          actor={actor}
          job={job}
          at={at}
          pageTypes={pageTypes}
          canOverwrite={rights.canOverwrite}
          isArchived={rights.isArchived}
          filter={one("filter") ?? "alle"}
          after={Number(one("nach")) || null}
        />
      )}
      {job.status === "read" && <Skipped skipped={job.skipped} />}
      {executed && (
        <ResultSection
          actor={actor}
          job={job}
          at={at}
          isArchived={rights.isArchived}
          filter={one("filter") ?? "alle"}
          after={Number(one("nach")) || null}
          absentAfter={one("fehlend")}
        />
      )}
      {needsTypes && (
        <details open={job.status !== "previewed"}>
          <summary className="min-h-target flex items-center text-sm underline">
            Zuordnung ansehen und ändern
          </summary>
          <Mapping actor={actor} job={job} at={at} pageTypes={pageTypes} />
        </details>
      )}
      {job.status !== "executed" && <DiscardForm {...at} />}
    </div>
  );
}

async function Mapping({
  actor,
  job,
  at,
  pageTypes,
}: {
  actor: Actor;
  job: PageImport;
  at: JobRef;
  pageTypes: { id: string; name: string }[];
}) {
  // shortcut: all types on one page; page them once a source names hundreds.
  const types = await listPageTypes(actor, job.id, {
    limit: Number.MAX_SAFE_INTEGER,
    after: null,
  });
  if (types.status !== "ok") notFound();
  const parent = job.parentId
    ? await getPageView(actor, at.place, job.parentId, DEFAULT_TIME_ZONE)
    : null;
  return (
    <section className="flex flex-col gap-2">
      <h3 className="text-base font-semibold">Zuordnung</h3>
      {job.parentId && !parent && (
        <Notice tone="error">
          Die gewählte Oberseite gibt es nicht mehr. Wähle eine andere.
        </Notice>
      )}
      <MappingForm
        {...at}
        types={types.items}
        pageTypes={pageTypes}
        defaultType={job.defaultType}
        parent={parent && { id: parent.id, title: parent.title }}
        keepOriginals={job.keepOriginals}
        isArchive={job.format === "buketz-page"}
      />
    </section>
  );
}
