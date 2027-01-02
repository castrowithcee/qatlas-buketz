import Link from "next/link";
import { notFound } from "next/navigation";
import { Notice } from "@/app/_ui/form";
import { More, Totals } from "@/app/_ui/page-import/parts";
import type { Actor } from "@/lib/auth/actor";
import { basePath, baseTablePath } from "@/lib/auth/routes";
import {
  listAbsentBaseEntries,
  listBaseExecution,
  listBaseReconciliation,
  type BaseExecutionItem,
  type BaseImport,
  type BaseReconciledItem,
  type BaseReconciliation,
} from "@/lib/import/bases";
import { BASE_EXECUTION_RESULTS } from "@/lib/import/bases/rules";
import {
  EXCEPTION_TEXTS,
  GAP_TEXTS,
  PROBLEM_TEXTS,
  RECONCILED_LABELS,
  RESULT_LABELS,
} from "../messages";
import { ResumeForm, type JobRef } from "./forms";

const PAGE_SIZE = 20;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Progress of a running or stopped execution, and the outcome of a finished one. */
export async function ResultSection({
  actor,
  job,
  at,
  isClosed,
  problemsAfter,
  exceptionsAfter,
  absentAfter,
}: {
  actor: Actor;
  job: BaseImport;
  at: JobRef;
  isClosed: boolean;
  problemsAfter: number | null;
  exceptionsAfter: number | null;
  absentAfter: string | null;
}) {
  const { execution, reconciliation } = job;
  if (!execution) notFound();
  const done = BASE_EXECUTION_RESULTS.reduce(
    (sum, result) => sum + execution[result],
    0,
  );
  const total = done + execution.remaining;
  const isDone = job.status === "executed";

  return (
    <section className="flex min-w-0 flex-col gap-3" aria-label="Ergebnis">
      <h3 className="text-base font-semibold">
        {isDone ? "Ergebnis" : "Fortschritt"}
      </h3>
      {!isDone && (
        <>
          <label className="flex flex-col gap-1 text-sm">
            <span role="status">
              {done} von {total} Einträgen bearbeitet
            </span>
            <progress
              className="accent-accent h-3 w-full"
              value={done}
              max={total || 1}
            />
          </label>
          {job.status === "failed" ? (
            <>
              <Notice tone="error">
                Der Import wurde unterbrochen. Was schon übernommen ist, bleibt.
                Setze ihn fort.
              </Notice>
              {!isClosed && <ResumeForm {...at} />}
            </>
          ) : (
            <details>
              <summary className="min-h-target flex items-center text-sm underline">
                Der Import kommt nicht voran?
              </summary>
              <ResumeForm {...at} />
            </details>
          )}
        </>
      )}
      <Totals
        rows={BASE_EXECUTION_RESULTS.map((result) => [
          RESULT_LABELS[result],
          execution[result],
        ])}
      />
      {isDone && (
        <Link
          href={basePath(at.workspaceId, at.baseId)}
          className="min-h-target flex items-center self-start text-sm underline"
        >
          Zur Base
        </Link>
      )}
      {isDone && reconciliation && (
        <>
          <Comparison at={at} reconciliation={reconciliation} />
          <Exceptions actor={actor} job={job} at={at} after={exceptionsAfter} />
          <Absent actor={actor} job={job} at={at} after={absentAfter} />
        </>
      )}
      <Problems actor={actor} job={job} at={at} after={problemsAfter} />
    </section>
  );
}

function Both({
  rows,
  caption,
}: {
  caption: string;
  rows: (readonly [string, number, number | null])[];
}) {
  return (
    <table className="w-full table-fixed text-left text-sm">
      <caption className="sr-only">{caption}</caption>
      <thead>
        <tr>
          <th scope="col" className="w-1/2">
            Was
          </th>
          <th scope="col" className="text-right">
            Quelle
          </th>
          <th scope="col" className="text-right">
            Qatlas One
          </th>
        </tr>
      </thead>
      <tbody>
        {rows.map(([label, source, base], n) => (
          <tr key={n} className="border-control border-t">
            <th scope="row" className="py-1 font-normal wrap-anywhere">
              {label}
            </th>
            <td className="text-right">{source}</td>
            <td className="text-right wrap-anywhere">{base ?? "selbst"}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function Comparison({
  at,
  reconciliation,
}: {
  at: JobRef;
  reconciliation: BaseReconciliation;
}) {
  // Imports of earlier releases have none of these, and a source without any is not listed.
  const { contents, folders, views, results, files } = reconciliation;
  const whole = [
    ["Dateien", contents],
    ["Dateien an Einträgen", files],
    ["Ordner", folders],
    ["Ansichten", views],
  ] as const;
  const wholeRows = whole.flatMap(([label, both]) =>
    both?.source ? [[label, both.source, both.base] as const] : [],
  );
  return (
    <div className="flex min-w-0 flex-col gap-3">
      <h4 className="text-sm font-semibold">Abgleich</h4>
      {wholeRows.length > 0 && (
        <Both caption="Abgleich der Base" rows={wholeRows} />
      )}
      {!!contents?.source && (
        <p className="text-sm">
          Dateien {RECONCILED_LABELS.different}: {contents.different}.{" "}
          {RECONCILED_LABELS.missing}: {contents.missing}.
        </p>
      )}
      {!!views?.incomplete && (
        <p className="text-sm">
          Ansichten, denen etwas fehlt: {views.incomplete}.
        </p>
      )}
      {!!results?.compared && (
        <p className="text-sm">
          Formelergebnisse verglichen: {results.compared}, davon abweichend:{" "}
          {results.different}.
        </p>
      )}
      {reconciliation.tables
        .filter((table) => table.action !== "skip")
        .map((table) => (
          <div key={table.table} className="flex min-w-0 flex-col gap-1">
            <h5 className="text-sm font-semibold wrap-anywhere">
              {table.tableId ? (
                <Link
                  prefetch={false}
                  href={baseTablePath(at.workspaceId, at.baseId, table.tableId)}
                  className="min-h-target inline-flex items-center underline"
                >
                  {table.name}
                </Link>
              ) : (
                table.name
              )}
            </h5>
            <Both
              caption={`Abgleich ${table.name}`}
              rows={[
                ["Einträge", table.entries.source, table.entries.base],
                ["Werte", table.values.source, table.values.base],
                ["Verknüpfungen", table.links.source, table.links.base],
                ...(table.files?.source
                  ? [["Dateien", table.files.source, table.files.base] as const]
                  : []),
              ]}
            />
            <p className="text-sm">
              {RECONCILED_LABELS.different}: {table.entries.different}.{" "}
              {RECONCILED_LABELS.missing}: {table.entries.missing}.{" "}
              {RECONCILED_LABELS.skipped}: {table.entries.skipped}. Ausnahmen:{" "}
              {table.exceptions}.
            </p>
            <details>
              <summary className="min-h-target flex items-center text-sm underline">
                Felder von {table.name}
              </summary>
              <Both
                caption={`Felder von ${table.name}`}
                rows={table.fields
                  .filter((field) => field.action !== "skip")
                  .map((field) => [field.name, field.source, field.base])}
              />
            </details>
          </div>
        ))}
      {reconciliation.structure.length > 0 && (
        <div className="text-sm">
          <h5 className="font-semibold">Fehlt an der Struktur</h5>
          <ul className="wrap-anywhere">
            {reconciliation.structure.map((gap, n) => (
              <li key={n}>
                {gap.name}: {GAP_TEXTS[gap.reason]}
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

type PartProps = { actor: Actor; job: BaseImport; at: JobRef };
const nameOfTable = (job: BaseImport, source: string) =>
  job.reconciliation?.tables.find((one) => one.table === source)?.name ??
  job.summary?.tables.find((one) => one.table === source)?.name ??
  source;

/** The name of a field with a colon, nothing where it is about the whole entry. */
function fieldLabel(
  job: BaseImport,
  source: string,
  field: string | null,
): string {
  const name = job.reconciliation?.tables
    .find((one) => one.table === source)
    ?.fields.find((one) => one.field === field)?.name;
  return name === undefined ? "" : `${name}: `;
}

/** Entries of which something did not come. */
async function Exceptions({
  actor,
  job,
  at,
  after,
}: PartProps & { after: number | null }) {
  const page = await listBaseReconciliation(actor, job.id, {
    limit: PAGE_SIZE,
    after,
    withExceptions: true,
    fields: ["number", "table", "title", "outcome", "exceptions"],
  });
  if (page.status !== "ok") return null;
  const items = page.items as BaseReconciledItem[];
  if (items.length === 0 && after === null) return null;
  return (
    <div className="flex flex-col gap-2 text-sm">
      <h4 className="font-semibold">Ausnahmen</h4>
      <ul className="flex flex-col gap-2">
        {items.map((item) => (
          <li
            key={item.number}
            className="border-control rounded-box flex min-w-0 flex-col gap-1 border p-3 wrap-anywhere"
          >
            <span className="font-semibold">{item.title}</span>
            <span className="text-muted">
              {nameOfTable(job, item.table)}, {RECONCILED_LABELS[item.outcome]}
            </span>
            {item.exceptions.map((exception, n) => (
              <span key={n}>
                {fieldLabel(job, item.table, exception.field)}
                {EXCEPTION_TEXTS[exception.reason]}
                {exception.value !== null && ` (${exception.value})`}
              </span>
            ))}
          </li>
        ))}
      </ul>
      {page.next !== null && (
        <More href={`${at.path}?ausnahmen=${page.next}`}>
          Weitere Ausnahmen
        </More>
      )}
    </div>
  );
}

/** Entries of earlier imports from the same source that the file does not name. */
async function Absent({
  actor,
  job,
  at,
  after,
}: PartProps & { after: string | null }) {
  const count = job.reconciliation!.absentEntries;
  if (count === 0) return null;
  const page = await listAbsentBaseEntries(actor, job.id, {
    limit: PAGE_SIZE,
    after: after !== null && UUID.test(after) ? after : null,
  });
  if (page.status !== "ok") return null;
  return (
    <div className="flex flex-col gap-1 text-sm">
      <h4 className="font-semibold">Fehlen in der Quelle: {count}</h4>
      <p className="text-muted">
        Diese Einträge stammen aus einem früheren Import und stehen nicht in der
        Datei. Sie bleiben.
      </p>
      <ul className="wrap-anywhere">
        {page.items.map((item) => (
          <li key={item.entryId}>
            {nameOfTable(job, item.table)}: Herkunfts-ID {item.id}
          </li>
        ))}
      </ul>
      {page.next !== null && (
        <More href={`${at.path}?fehlend=${page.next}`}>
          Weitere fehlende Einträge
        </More>
      )}
    </div>
  );
}

/** What the execution did not write, in whole or in part. */
async function Problems({
  actor,
  job,
  at,
  after,
}: PartProps & { after: number | null }) {
  const page = await listBaseExecution(actor, job.id, {
    limit: PAGE_SIZE,
    after,
    withProblems: true,
    fields: ["number", "table", "title", "result", "problems"],
  });
  if (page.status !== "ok") return null;
  const items = page.items as BaseExecutionItem[];
  if (items.length === 0 && after === null) return null;
  return (
    <div className="flex flex-col gap-2 text-sm">
      <h4 className="font-semibold">Nicht oder nur teilweise übernommen</h4>
      <ul className="flex flex-col gap-2">
        {items.map((item) => (
          <li
            key={item.number}
            className="border-control rounded-box flex min-w-0 flex-col gap-1 border p-3 wrap-anywhere"
          >
            <span className="font-semibold">{item.title}</span>
            <span className="text-muted">
              {nameOfTable(job, item.table)}
              {item.result && `, ${RESULT_LABELS[item.result]}`}
            </span>
            {item.problems.map((problem, n) => (
              <span key={n}>
                {fieldLabel(job, item.table, problem.field)}
                {PROBLEM_TEXTS[problem.code]}
              </span>
            ))}
          </li>
        ))}
      </ul>
      {page.next !== null && (
        <More href={`${at.path}?probleme=${page.next}`}>Weitere Einträge</More>
      )}
    </div>
  );
}
