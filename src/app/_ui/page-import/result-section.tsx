import Link from "next/link";
import { notFound } from "next/navigation";
import { Notice } from "@/app/_ui/form";
import type { Actor } from "@/lib/auth/actor";
import { pagePath } from "@/lib/auth/routes";
import {
  listAbsentEntries,
  listPageExecution,
  type PageExecutionFinding,
  type PageExecutionItem,
  type PageImport,
  type PageReconciliation,
} from "@/lib/import/pages";
import {
  PAGE_EXECUTION_RESULTS,
  type PageExecutionResult,
  type PageImportKind,
} from "@/lib/import/pages/rules";
import { ResumeForm, type JobRef } from "./forms";
import {
  contentErrorText,
  ERROR_TEXTS,
  problemText,
  RESULT_LABELS,
} from "./messages";
import { Filters, Findings, More, Skipped, Totals } from "./parts";

const PAGE_SIZE = 50;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type Query = {
  finding?: PageExecutionFinding;
  result?: PageExecutionResult;
  kind?: PageImportKind;
};
const FILTERS: [string, string, Query][] = [
  ["alle", "Alle", {}],
  ["probleme", "Mit Problemen", { finding: "problems" }],
  ["nicht", "Nicht übernommen", { result: "rejected" }],
  ["links", "Links ohne Ziel", { finding: "links" }],
  ["hinweise", "Hinweise", { finding: "notes" }],
  ["dateien", "Dateien", { kind: "file" }],
];

/** Progress of a running or stopped execution, and the outcome of a finished one. */
export async function ResultSection({
  actor,
  job,
  at,
  isArchived,
  filter,
  after,
  absentAfter,
}: {
  actor: Actor;
  job: PageImport;
  at: JobRef;
  isArchived: boolean;
  filter: string;
  after: number | null;
  absentAfter: string | null;
}) {
  const { execution } = job;
  if (!execution) notFound();
  const isDone = job.status === "executed";
  const done = execution.total - execution.remaining;
  const resume = isArchived ? (
    <Notice tone="error">
      Dieser Ort ist archiviert. Stelle ihn wieder her, um fortzusetzen.
    </Notice>
  ) : (
    <ResumeForm {...at} />
  );
  return (
    <section className="flex flex-col gap-3" aria-label="Ergebnis">
      <h3 className="text-base font-semibold">
        {isDone ? "Ergebnis" : "Fortschritt"}
      </h3>
      {!isDone && (
        <>
          <label className="flex flex-col gap-1 text-sm">
            <span role="status">
              {done} von {execution.total} Seiten und Dateien bearbeitet
            </span>
            <progress
              className="accent-accent h-3 w-full"
              value={done}
              max={execution.total || 1}
            />
          </label>
          {job.status === "failed" ? (
            <>
              <Notice tone="error">
                Der Import wurde unterbrochen. Was schon angelegt ist, bleibt.{" "}
                {job.errorCode === "parent_missing"
                  ? "Die gewählte Oberseite gibt es nicht mehr. Stelle sie wieder her und setze fort, oder beginne einen neuen Import."
                  : job.errorCode && ERROR_TEXTS[job.errorCode]}
              </Notice>
              {resume}
            </>
          ) : (
            <details>
              <summary className="min-h-target flex items-center text-sm underline">
                Der Import kommt nicht voran?
              </summary>
              {resume}
            </details>
          )}
        </>
      )}
      <Totals
        rows={PAGE_EXECUTION_RESULTS.map((result) => [
          RESULT_LABELS[result],
          execution[result],
        ])}
      />
      {isDone && job.reconciliation && (
        <>
          <Comparison reconciliation={job.reconciliation} />
          <Absent
            actor={actor}
            job={job}
            at={at}
            counted={job.reconciliation.absent}
            after={absentAfter}
          />
        </>
      )}
      <Skipped skipped={job.skipped} />
      <Entries actor={actor} job={job} at={at} filter={filter} after={after} />
    </section>
  );
}

function Comparison({
  reconciliation: r,
}: {
  reconciliation: PageReconciliation;
}) {
  const rows = [
    ["Seiten", r.pages],
    ["Unterseiten am richtigen Platz", r.subpages],
    ["Dateien", r.files],
    ["Links mit Ziel", r.links],
  ] as const;
  return (
    <div className="flex flex-col gap-1 text-sm">
      <h4 className="font-semibold">Abgleich</h4>
      <table className="w-full text-left">
        <thead>
          <tr>
            <th scope="col">Was</th>
            <th scope="col" className="text-right">
              Quelle
            </th>
            <th scope="col" className="text-right">
              Qatlas One
            </th>
          </tr>
        </thead>
        <tbody>
          {rows.map(([label, both]) => (
            <tr key={label} className="border-control border-t">
              <th scope="row" className="py-1 font-normal">
                {label}
              </th>
              <td className="text-right">{both.source}</td>
              <td className="text-right">{both.here}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <p>
        Mit Abweichung: {r.pages.different + r.files.different}. Fehlen in
        Qatlas One: {r.pages.missing + r.files.missing}. Im Papierkorb:{" "}
        {r.pages.trashed + r.files.trashed}.
      </p>
    </div>
  );
}

/** What earlier imports from this source made and this one does not hold. */
async function Absent({
  actor,
  job,
  at,
  counted,
  after,
}: {
  actor: Actor;
  job: PageImport;
  at: JobRef;
  counted: PageReconciliation["absent"];
  after: string | null;
}) {
  if (counted.pages + counted.files + counted.trashed === 0) return null;
  const page = await listAbsentEntries(actor, job.id, {
    limit: PAGE_SIZE,
    after: after !== null && UUID.test(after) ? after : null,
  });
  if (page.status !== "ok") return null;
  return (
    <div className="flex flex-col gap-1 text-sm">
      <h4 className="font-semibold">
        Fehlen in der Quelle: {counted.pages + counted.files}
      </h4>
      <p className="text-muted">
        Sie stammen aus einem früheren Import. Sie bleiben, wie sie sind.
        {counted.trashed > 0 &&
          ` Weitere liegen im Papierkorb: ${counted.trashed}.`}
      </p>
      <ul>
        {page.items.map((item) => (
          <li key={item.objectId}>
            <ObjectLink
              at={at}
              kind={item.kind}
              id={item.objectId}
              name={item.path}
            />
          </li>
        ))}
      </ul>
      {page.next !== null && (
        <More href={`${at.path}?fehlend=${page.next}`}>Weitere fehlende</More>
      )}
    </div>
  );
}

function ObjectLink({
  at,
  kind,
  id,
  name,
}: {
  at: JobRef;
  kind: PageImportKind;
  id: string;
  name: string;
}) {
  const className =
    "min-h-target flex items-center [overflow-wrap:anywhere] underline";
  return kind === "page" ? (
    <Link
      href={pagePath(at.workspaceId, at.place, id)}
      prefetch={false}
      className={className}
    >
      {name}
    </Link>
  ) : (
    <a href={`/api/v1/files/${id}/content`} className={className}>
      {name}
    </a>
  );
}

async function Entries({
  actor,
  job,
  at,
  filter,
  after,
}: {
  actor: Actor;
  job: PageImport;
  at: JobRef;
  filter: string;
  after: number | null;
}) {
  const [shown, , query] = FILTERS.find(([id]) => id === filter) ?? FILTERS[0]!;
  const page = await listPageExecution(actor, job.id, {
    ...query,
    limit: PAGE_SIZE,
    after,
    fields: [
      "number",
      "kind",
      "path",
      "title",
      "result",
      "objectId",
      "problems",
      "openLinks",
      "openLinkCount",
      "notes",
      "noteCount",
      "error",
    ],
  });
  if (page.status !== "ok") return null;
  const items = page.items as PageExecutionItem[];
  const isArchive = job.format === "qatlas-one-page";
  const unit = isArchive ? "Baustein" : "Zeile";
  const href = (id: string, next?: number) => {
    const params = new URLSearchParams(id === "alle" ? {} : { filter: id });
    if (next !== undefined) params.set("nach", String(next));
    const text = params.toString();
    return text ? `${at.path}?${text}` : at.path;
  };
  return (
    <div className="flex flex-col gap-2 text-sm">
      <h4 className="font-semibold">Seiten und Dateien</h4>
      <Filters
        label="Filter des Ergebnisses"
        filters={FILTERS.map(([id, label]) => [id, label])}
        shown={shown}
        href={(id) => href(id)}
      />
      {items.length === 0 && (
        <p className="text-muted">Nichts in dieser Auswahl.</p>
      )}
      <ul className="flex flex-col gap-2">
        {items.map((item) => (
          <li
            key={item.number}
            className="border-control rounded-box flex min-w-0 flex-col gap-1 border p-3 [overflow-wrap:anywhere]"
          >
            {item.objectId &&
            item.result &&
            item.result !== "rejected" &&
            item.result !== "trashed" ? (
              <ObjectLink
                at={at}
                kind={item.kind}
                id={item.objectId}
                name={item.title}
              />
            ) : (
              <span className="font-semibold">{item.title}</span>
            )}
            <span className="text-muted">
              {item.kind === "page" ? "Seite" : "Datei"},{" "}
              {item.result ? RESULT_LABELS[item.result] : "Kommt noch"}
            </span>
            {!isArchive && <span className="text-muted">{item.path}</span>}
            {item.problems.map((problem, n) => (
              <span key={n}>{problemText(problem)}</span>
            ))}
            {item.error && <span>{contentErrorText(item.error, unit)}</span>}
            <Findings
              notes={item.notes}
              noteCount={item.noteCount}
              links={item.openLinks ?? []}
              linkCount={item.openLinkCount ?? 0}
              unit={unit}
            />
          </li>
        ))}
      </ul>
      {(after !== null || page.next !== null) && (
        <nav aria-label="Seiten der Ergebnisse" className="flex gap-2">
          {after !== null && <More href={href(shown)}>Zum Anfang</More>}
          {page.next !== null && (
            <More href={href(shown, page.next)}>Weitere Einträge</More>
          )}
        </nav>
      )}
    </div>
  );
}
