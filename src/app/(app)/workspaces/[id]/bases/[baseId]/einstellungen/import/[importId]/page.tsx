import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { AutoRefresh } from "@/app/(app)/workspaces/[id]/projekte/[projectId]/einstellungen/import/[importId]/auto-refresh";
import { germanReason } from "@/app/(app)/workspaces/[id]/projekte/[projectId]/einstellungen/import/messages";
import {
  Steps,
  type Step,
} from "@/app/(app)/workspaces/[id]/projekte/[projectId]/einstellungen/import/steps";
import { Notice } from "@/app/_ui/form";
import type { Actor } from "@/lib/auth/actor";
import { baseImportPath } from "@/lib/auth/routes";
import {
  CSV_FIELD_TYPES,
  getBaseImport,
  listSkippedBaseRows,
  type BaseImport,
} from "@/lib/import/bases";
import { hasPlacePermission } from "@/lib/permissions";
import { requireBase } from "../../../base";
import { ERROR_TEXTS, RETRYABLE, STATUS_LABELS } from "../messages";
import { loadMapping, typeChoices, type Mapping } from "./data";
import {
  ApplyTarget,
  ColumnsForm,
  DiscardForm,
  MappingForm,
  RetryForm,
  type ColumnRow,
  type JobRef,
} from "./forms";
import { PreviewSection } from "./preview-section";
import { ResultSection } from "./result-section";

export const metadata: Metadata = { title: "Import – Qatlas One" };

const STEP: Record<BaseImport["status"], Step> = {
  uploading: "Datei",
  reading: "Datei",
  analyzed: "Zuordnung",
  read: "Zuordnung",
  previewing: "Vorschau",
  previewed: "Vorschau",
  failed: "Vorschau",
  executing: "Ergebnis",
  executed: "Ergebnis",
};

export default async function BaseImportJobPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string; baseId: string; importId: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { id, baseId, importId } = await params;
  const { actor, base, canManage } = await requireBase(id, baseId);
  const [canEdit, job] = await Promise.all([
    hasPlacePermission("base", actor, baseId, "project.edit"),
    getBaseImport(actor, importId),
  ]);
  if (!canEdit || !job || job.baseId !== baseId) notFound();
  const query = await searchParams;
  const one = (name: string) => {
    const value = query[name];
    return typeof value === "string" ? value : null;
  };
  const at: JobRef = {
    workspaceId: id,
    baseId,
    importId: job.id,
    version: job.version,
    path: baseImportPath(id, baseId, job.id),
  };
  const executed =
    job.status === "executing" ||
    job.status === "executed" ||
    (job.status === "failed" && job.summary !== null);
  const isRead = job.entryCount !== null;
  const asked = one("tabelle");
  const target =
    asked === "neu" || base.tables.some((table) => table.id === asked)
      ? asked!
      : "";
  const mapping =
    isRead && !executed ? await loadMapping(actor, baseId, job.id) : null;
  const csvEntry = mapping?.entries.find((e) => e.kind === "table");
  const applies =
    job.format === "csv" &&
    job.status === "read" &&
    target !== "" &&
    csvEntry !== undefined &&
    (target === "neu"
      ? csvEntry.action !== "new" || csvEntry.because !== "decision"
      : csvEntry.target !== target);
  const columns =
    job.csv && !executed ? (
      <Columns job={job} at={at} target={target} tables={base.tables} />
    ) : null;

  return (
    <div className="flex min-w-0 flex-col gap-4">
      <Link
        href={baseImportPath(id, baseId)}
        className="min-h-target flex items-center self-start text-sm underline"
      >
        Zurück zu den Importen
      </Link>
      <h2 className="text-base font-semibold wrap-anywhere">
        Import: {job.source ?? "Ohne Namen"}
      </h2>
      <Steps current={executed ? "Ergebnis" : STEP[job.status]} />
      <p className="text-muted text-sm">
        {isRead &&
          `Tabellen: ${job.tableCount}, Einträge: ${job.entryCount}, Verknüpfungen: ${job.linkCount}. `}
        {STATUS_LABELS[job.status]}.
      </p>
      {base.archived && job.status !== "executed" && (
        <Notice>Diese Base ist archiviert. Sie nimmt gerade nichts auf.</Notice>
      )}
      {!base.archived && !base.isOpen && job.status !== "executed" && (
        <Notice>
          Diese Base ist für dich gesperrt. Sie nimmt gerade nichts auf.
        </Notice>
      )}
      {(job.status === "reading" ||
        job.status === "previewing" ||
        job.status === "executing") && <AutoRefresh />}
      {(job.status === "reading" || job.status === "previewing") && (
        <>
          <Notice>
            {job.status === "reading"
              ? "Die Datei wird gelesen. Danach geht es von selbst weiter."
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
        <Notice>
          Das Hochladen wurde nicht abgeschlossen. Verwirf den Import und lade
          die Datei neu hoch.
        </Notice>
      )}
      {job.status === "failed" && !executed && (
        <Failure job={job} at={at} isRead={isRead} />
      )}
      <CsvFindings
        actor={actor}
        job={job}
        at={at}
        after={Number(one("zeilen")) || null}
      />
      {job.status === "analyzed" && columns}
      {applies && (
        <ApplyTarget {...at} source={csvEntry.source} target={target} />
      )}
      {job.status === "previewed" && mapping && (
        <PreviewSection
          actor={actor}
          job={job}
          at={at}
          mapping={mapping}
          canManage={canManage}
          isClosed={base.archived || !base.isOpen}
          filter={one("filter") ?? "alle"}
          table={one("t") ?? ""}
          after={Number(one("nach")) || null}
        />
      )}
      {executed && (
        <ResultSection
          actor={actor}
          job={job}
          at={at}
          isClosed={base.archived || !base.isOpen}
          problemsAfter={Number(one("probleme")) || null}
          exceptionsAfter={Number(one("ausnahmen")) || null}
          absentAfter={one("fehlend")}
        />
      )}
      {mapping && (
        <MappingSection
          at={at}
          mapping={mapping}
          isOpen={job.status !== "previewed"}
        />
      )}
      {job.status !== "analyzed" && columns && (
        <details>
          <summary className="min-h-target flex items-center text-sm underline">
            Spalten und Lesart ändern
          </summary>
          {columns}
        </details>
      )}
      {job.status !== "executed" && <DiscardForm {...at} />}
    </div>
  );
}

function MappingSection({
  at,
  mapping,
  isOpen,
}: {
  at: JobRef;
  mapping: Mapping;
  isOpen: boolean;
}) {
  return (
    <details open={isOpen}>
      <summary className="min-h-target flex items-center text-sm underline">
        Zuordnung ansehen und ändern
      </summary>
      <p className="text-muted pb-2 text-sm">
        Passt der Vorschlag, fordere gleich die Vorschau an. Nach dem Wechsel
        einer Zieltabelle erst speichern, dann die Felder prüfen.
      </p>
      <MappingForm
        {...at}
        version={mapping.version}
        tables={mapping.tables}
        persons={mapping.persons}
      />
    </details>
  );
}

function Failure({
  job,
  at,
  isRead,
}: {
  job: BaseImport;
  at: JobRef;
  isRead: boolean;
}) {
  const code = job.errorCode ?? "internal";
  return (
    <>
      <Notice tone="error">{ERROR_TEXTS[code]}</Notice>
      {job.error && (
        <div className="text-sm wrap-anywhere">
          <p>Stelle in der Datei: {job.error.path || "Anfang"}</p>
          <p>{germanReason(job.error.message)}</p>
          <details>
            <summary className="min-h-target flex items-center underline">
              Meldung des Lesers
            </summary>
            <p lang="en">{job.error.message}</p>
          </details>
        </div>
      )}
      {RETRYABLE.includes(code) ? (
        <RetryForm
          {...at}
          step={isRead ? "preview" : "reading"}
          label="Erneut versuchen"
        />
      ) : (
        <Link
          href={baseImportPath(at.workspaceId, at.baseId)}
          className="min-h-target flex items-center self-start text-sm underline"
        >
          Neu hochladen
        </Link>
      )}
    </>
  );
}

/** What of a CSV file does not come along. */
async function CsvFindings({
  actor,
  job,
  at,
  after,
}: {
  actor: Actor;
  job: BaseImport;
  at: JobRef;
  after: number | null;
}) {
  const { csv } = job;
  if (!csv?.reading) return null;
  const skipped = csv.skippedRows
    ? await listSkippedBaseRows(actor, job.id, { limit: 50, after })
    : null;
  return (
    <section className="flex flex-col gap-2 text-sm">
      {csv.missingOriginId && (
        <Notice>
          Ohne Spalte für die Herkunfts-ID legt ein zweiter Import alle Einträge
          erneut an.
        </Notice>
      )}
      {!!csv.unmappedColumns?.length && (
        <p className="wrap-anywhere">
          Nicht übernommene Spalten: {csv.unmappedColumns.join(", ")}
        </p>
      )}
      {skipped?.status === "ok" && (
        <>
          <h3 className="text-base font-semibold">
            Ausgelassene Zeilen: {csv.skippedRows}
          </h3>
          <ul className="flex flex-col gap-1">
            {skipped.items.map((row) => (
              <li key={`${row.line}-${row.column}`} className="wrap-anywhere">
                Zeile {row.line}
                {row.name !== null && `, Spalte ${row.name}`}:{" "}
                {germanReason(row.reason)}
              </li>
            ))}
          </ul>
          {skipped.next !== null && (
            <Link
              href={`${at.path}?zeilen=${skipped.next}`}
              className="min-h-target flex items-center self-start underline"
            >
              Weitere Zeilen
            </Link>
          )}
        </>
      )}
    </section>
  );
}

function Columns({
  job,
  at,
  target,
  tables,
}: {
  job: BaseImport;
  at: JobRef;
  target: string;
  tables: { id: string; name: string }[];
}) {
  const csv = job.csv!;
  const { reading } = csv;
  const columns: ColumnRow[] = csv.columns.map((found) => {
    const chosen = reading?.columns.find((c) => c.column === found.column);
    const field = chosen?.to === "field" ? chosen : null;
    const format = field ? (field.format ?? null) : found.format;
    return {
      column: found.column,
      header: found.name,
      examples: found.examples,
      use: reading ? (chosen?.to ?? "skip") : found.to,
      name: field?.name ?? found.name.slice(0, 100),
      type: field?.type ?? found.type,
      format: format ? JSON.stringify(format) : "",
    };
  });
  return (
    <ColumnsForm
      // Another look at the file makes other columns.
      key={csv.delimiter}
      {...at}
      columns={columns}
      tables={tables.map(({ id, name }) => ({ id, name }))}
      target={target}
      types={typeChoices(CSV_FIELD_TYPES)}
      reading={{
        delimiter: csv.delimiter,
        decimalSeparator: reading?.decimalSeparator ?? csv.decimalSeparator,
        slashDates: reading?.slashDates ?? csv.slashDates,
        listSeparator: reading?.listSeparator ?? csv.listSeparator ?? ",",
        tableName: reading?.tableName ?? (job.source ?? "").slice(0, 100),
        rows: csv.rows,
      }}
    />
  );
}
