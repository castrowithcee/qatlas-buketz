import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Notice } from "@/app/_ui/form";
import type { Actor } from "@/lib/auth/actor";
import { projectImportPath } from "@/lib/auth/routes";
import {
  getImport,
  listMapping,
  listSkippedRows,
  loadTargets,
  type MappingEntry,
  type TaskImport,
  type Targets,
} from "@/lib/import";
import { requireProject } from "../../../project";
import { choiceOf, keyField } from "../form-values";
import { germanReason, STATUS_LABELS } from "../messages";
import { Steps, type Step } from "../steps";
import { AutoRefresh } from "./auto-refresh";
import { DiscardForm } from "./discard-form";
import { MappingForm, type MappingRow } from "./mapping-form";
import { PreviewSection } from "./preview-section";
import { ResultSection } from "./result-section";

export const metadata: Metadata = { title: "Import – Qatlas One" };

const PAGE_SIZE = 50;
const STEP: Record<TaskImport["status"], Step> = {
  uploaded: "Zuordnung",
  previewing: "Vorschau",
  previewed: "Vorschau",
  failed: "Vorschau",
  executing: "Ergebnis",
  executed: "Ergebnis",
};

export default async function ImportJobPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string; projectId: string; importId: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { id, projectId, importId } = await params;
  const { actor } = await requireProject(id, projectId);
  const job = await getImport(actor, importId);
  if (!job || job.projectId !== projectId) notFound();
  const query = await searchParams;
  // An execution that failed keeps its numbers, a failed preview has none.
  const executed =
    job.status === "executing" ||
    job.status === "executed" ||
    (job.status === "failed" && job.execution !== null);
  const one = (value: string | string[] | undefined) =>
    typeof value === "string" ? value : null;

  return (
    <>
      <Link
        href={projectImportPath(id, projectId)}
        className="min-h-target flex items-center self-start text-sm underline"
      >
        Zurück zum Import
      </Link>
      <h2 className="text-base font-semibold break-all">
        Import: {job.source}
      </h2>
      <Steps current={executed ? "Ergebnis" : STEP[job.status]} />
      <p className="text-muted text-sm">
        Aufgaben: {job.taskCount}, Kommentare: {job.commentCount}.{" "}
        {STATUS_LABELS[job.status]}.
      </p>
      <Warnings
        actor={actor}
        job={job}
        base={projectImportPath(id, projectId, job.id)}
        after={Number(query.zeilen) || null}
      />
      {(job.status === "previewing" || job.status === "executing") && (
        <AutoRefresh />
      )}
      {job.status === "previewing" && (
        <Notice>
          Die Vorschau wird berechnet. Sie erscheint hier von selbst.
        </Notice>
      )}
      {job.status === "failed" && !executed && (
        <Notice tone="error">
          Die Vorschau ist fehlgeschlagen. Fordere sie erneut an.
        </Notice>
      )}
      {job.status === "previewed" && (
        <PreviewSection
          actor={actor}
          workspaceId={id}
          projectId={projectId}
          job={job}
          filter={one(query.filter) ?? "all"}
          after={Number(query.nach) || null}
        />
      )}
      {executed && (
        <ResultSection
          actor={actor}
          workspaceId={id}
          projectId={projectId}
          job={job}
          after={Number(query.probleme) || null}
          absentAfter={one(query.fehlend)}
        />
      )}
      {!executed && (
        <details open={job.status !== "previewed" || query.seite !== undefined}>
          <summary className="min-h-target flex items-center text-sm underline">
            Zuordnung ansehen und ändern
          </summary>
          <Mapping
            actor={actor}
            workspaceId={id}
            projectId={projectId}
            job={job}
            page={Number(query.seite) || 1}
          />
        </details>
      )}
      <DiscardForm
        workspaceId={id}
        projectId={projectId}
        importId={job.id}
        version={job.version}
      />
    </>
  );
}

async function Warnings({
  actor,
  job,
  base,
  after,
}: {
  actor: Actor;
  job: TaskImport;
  base: string;
  after: number | null;
}) {
  const { csv } = job;
  if (!csv) return null;
  const skipped = csv.skippedRows
    ? await listSkippedRows(actor, job.id, { limit: 50, after })
    : null;
  return (
    <section className="flex flex-col gap-2 text-sm">
      {csv.missingOriginId && (
        <Notice>
          Ohne Spalte für die Kennung in der Quelle legt ein zweiter Import alle
          Aufgaben erneut an.
        </Notice>
      )}
      {csv.unmappedColumns.length > 0 && (
        <p className="break-all">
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
              <li
                key={`${row.line}-${row.column}`}
                className="[overflow-wrap:anywhere] break-words"
              >
                Zeile {row.line}
                {row.name !== null && `, Spalte ${row.name}`}:{" "}
                {germanReason(row.reason)}
              </li>
            ))}
          </ul>
          {skipped.next !== null && (
            <Link
              href={`${base}?zeilen=${skipped.next}`}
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

function optionsOf(
  entry: MappingEntry,
  entries: MappingEntry[],
  targets: Targets,
) {
  if (entry.kind !== "option") return targets[entry.kind];
  const field = entries.find(
    (e) => e.kind === "field" && e.source === entry.field,
  );
  return targets.field.find(({ id }) => id === field?.target)?.options ?? [];
}

async function Mapping({
  actor,
  workspaceId,
  projectId,
  job,
  page,
}: {
  actor: Actor;
  workspaceId: string;
  projectId: string;
  job: TaskImport;
  page: number;
}) {
  // All at once, to count what is open. The form shows one page of them.
  const mapping = await listMapping(actor, job.id, {
    limit: Number.MAX_SAFE_INTEGER,
    after: null,
  });
  const targets = await loadTargets(actor, { projectId, workspaceId });
  if (!mapping || mapping === "invalid_cursor" || !targets) notFound();
  const entries = mapping.items;
  const open = entries.filter((e) => e.target === null && !e.decided).length;
  const pages = Math.max(1, Math.ceil(entries.length / PAGE_SIZE));
  const current = Math.min(Math.max(1, Math.trunc(page)), pages);
  const rows: MappingRow[] = entries
    .slice((current - 1) * PAGE_SIZE, current * PAGE_SIZE)
    .map((entry) => ({
      key: keyField(entry),
      kind: entry.kind,
      field: entry.field,
      source: entry.source,
      choice: choiceOf(entry),
      suggested: !entry.decided,
      options: optionsOf(entry, entries, targets)
        // The form never gets everybody.
        .filter(({ id }) => entry.kind !== "person" || id === entry.target)
        .map(({ id, name, category, color }) => ({
          id,
          name,
          category,
          color,
        })),
      ...(entry.kind === "person" && {
        people: { kind: "assignees", at: { placeIds: [projectId] } },
      }),
    }));

  return (
    <section className="flex flex-col gap-2">
      <h3 className="text-base font-semibold">Zuordnung</h3>
      <p className="text-muted text-sm">
        {entries.length === 0
          ? "Die Datei nennt nichts, was zugeordnet werden muss."
          : open === 0
            ? "Keine Werte offen."
            : `Offene Werte: ${open}. Sie werden nicht übernommen.`}
      </p>
      <MappingForm
        key={current}
        workspaceId={workspaceId}
        projectId={projectId}
        importId={job.id}
        version={mapping.version}
        rows={rows}
        page={current}
        pages={pages}
      />
    </section>
  );
}
