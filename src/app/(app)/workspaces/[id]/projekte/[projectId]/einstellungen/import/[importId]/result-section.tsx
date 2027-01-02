import Link from "next/link";
import { notFound } from "next/navigation";
import { buttonClass } from "@/app/_ui/button";
import { Notice } from "@/app/_ui/form";
import type { Actor } from "@/lib/auth/actor";
import { projectImportPath, taskPath } from "@/lib/auth/routes";
import {
  EXECUTION_RESULTS,
  listAbsentTasks,
  listExecution,
  type ExecutionItem,
  type Reconciliation,
  type TaskImport,
} from "@/lib/import";
import { RESULT_LABELS } from "../messages";
import { problemText, type Names } from "../value-text";
import { ResumeForm } from "./execute-form";
import { loadNames, loadTitles } from "./names";

const PAGE_SIZE = 20;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Progress of a running or stopped execution, and the outcome of a finished one. */
export async function ResultSection({
  actor,
  workspaceId,
  projectId,
  job,
  after,
  absentAfter,
}: {
  actor: Actor;
  workspaceId: string;
  projectId: string;
  job: TaskImport;
  after: number | null;
  absentAfter: string | null;
}) {
  const { execution } = job;
  if (!execution) notFound();
  const base = projectImportPath(workspaceId, projectId, job.id);
  const total = job.taskCount;
  const done = total - execution.remaining;
  const resume = (
    <ResumeForm
      workspaceId={workspaceId}
      projectId={projectId}
      importId={job.id}
      version={job.version}
      path={base}
    />
  );
  const counts = (
    <dl className="grid grid-cols-1 gap-y-1 text-sm sm:grid-cols-2 sm:gap-x-4">
      {[
        ...EXECUTION_RESULTS.map((r) => [RESULT_LABELS[r], execution[r]]),
        ["Neue Kommentare", execution.newComments],
      ].map(([label, count]) => (
        <div key={label} className="flex justify-between gap-2">
          <dt>{label}</dt>
          <dd className="font-semibold">{count}</dd>
        </div>
      ))}
    </dl>
  );

  return (
    <section className="flex flex-col gap-3" aria-label="Ergebnis">
      <h3 className="text-base font-semibold">
        {job.status === "executed" ? "Ergebnis" : "Fortschritt"}
      </h3>
      {job.status !== "executed" && (
        <>
          <label className="flex flex-col gap-1 text-sm">
            <span role="status">
              {done} von {total} Aufgaben bearbeitet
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
      {counts}
      {job.status === "executed" && job.reconciliation && (
        <>
          <Comparison reconciliation={job.reconciliation} />
          <Absent
            actor={actor}
            workspaceId={workspaceId}
            projectId={projectId}
            job={job}
            after={absentAfter}
          />
        </>
      )}
      <LeftOut
        actor={actor}
        workspaceId={workspaceId}
        projectId={projectId}
        job={job}
        after={after}
      />
    </section>
  );
}

function Comparison({ reconciliation: r }: { reconciliation: Reconciliation }) {
  const rows = [
    ["Aufgaben", r.tasks],
    ["Hauptaufgaben zugeordnet", r.subtasks],
    ["Abhängigkeiten", r.dependencies],
    ["Feldwerte", r.fieldValues],
    ["Kommentare", r.comments],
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
        Aufgaben mit Abweichung: {r.tasks.different}. Fehlen in Qatlas One:{" "}
        {r.tasks.missing}. Im Papierkorb: {r.tasks.trashed}. Nicht abbildbare
        Werte: {r.unmapped}.
        {r.comments.deleted > 0 &&
          ` Gelöschte Kommentare: ${r.comments.deleted}.`}
      </p>
    </div>
  );
}

type PartProps = {
  actor: Actor;
  workspaceId: string;
  projectId: string;
  job: TaskImport;
};

/** Tasks of earlier imports from the same source that the file does not name. */
async function Absent({
  actor,
  workspaceId,
  projectId,
  job,
  after,
}: PartProps & { after: string | null }) {
  const counted = job.reconciliation!.absentTasks;
  if (counted.tasks + counted.trashed === 0) return null;
  const page = await listAbsentTasks(actor, job.id, {
    limit: PAGE_SIZE,
    after: after !== null && UUID.test(after) ? after : null,
  });
  if (page.status !== "ok") return null;
  const titles = await loadTitles(
    actor,
    page.items.map(({ taskId }) => taskId),
  );
  return (
    <div className="flex flex-col gap-1 text-sm">
      <h4 className="font-semibold">Fehlen in der Quelle: {counted.tasks}</h4>
      <p className="text-muted">
        Diese Aufgaben stammen aus einem früheren Import und stehen nicht in der
        Datei. Sie bleiben.
        {counted.trashed > 0 &&
          ` Weitere liegen im Papierkorb: ${counted.trashed}.`}
      </p>
      <ul>
        {page.items.map(({ id, taskId }) => (
          <li key={taskId}>
            <Link
              prefetch={false}
              href={taskPath(workspaceId, projectId, taskId)}
              className="min-h-target flex items-center [overflow-wrap:anywhere] underline"
            >
              {titles.get(taskId) ?? id}
            </Link>
          </li>
        ))}
      </ul>
      {page.next !== null && (
        <Link
          href={`${projectImportPath(workspaceId, projectId, job.id)}?fehlend=${page.next}`}
          className={`${buttonClass()} self-start`}
        >
          Weitere fehlende Aufgaben
        </Link>
      )}
    </div>
  );
}

/** Tasks that were not taken over, in whole or in part, each with its reason. */
async function LeftOut({
  actor,
  workspaceId,
  projectId,
  job,
  after,
}: PartProps & { after: number | null }) {
  const page = await listExecution(actor, job.id, {
    limit: PAGE_SIZE,
    after,
    leftOut: true,
    fields: ["number", "title", "result", "taskId", "problems"],
  });
  if (page.status !== "ok") return null;
  const items = page.items as ExecutionItem[];
  if (items.length === 0) {
    return job.status === "executed" && after === null ? (
      <p className="text-sm">Alle Aufgaben wurden ohne Hinweis bearbeitet.</p>
    ) : null;
  }
  const known: Names = {
    names: await loadNames(actor, workspaceId, projectId),
    titles: new Map(),
  };
  const base = projectImportPath(workspaceId, projectId, job.id);
  return (
    <div className="flex flex-col gap-2 text-sm">
      <h4 className="font-semibold">Nicht oder nur teilweise übernommen</h4>
      <ul className="flex flex-col gap-2">
        {items.map((item) => (
          <li
            key={item.number}
            className="border-control rounded-box flex min-w-0 flex-col gap-1 border p-3 [overflow-wrap:anywhere]"
          >
            <span className="font-semibold">{item.title}</span>
            <span className="text-muted">
              Aufgabe {item.number}
              {item.result && `, ${RESULT_LABELS[item.result]}`}
            </span>
            {item.problems.map((problem, n) => (
              <span key={n}>{problemText(problem, known)}</span>
            ))}
            {item.result === "trashed" && (
              <span>Die Aufgabe liegt im Papierkorb.</span>
            )}
          </li>
        ))}
      </ul>
      {page.next !== null && (
        <Link
          href={`${base}?probleme=${page.next}`}
          className={`${buttonClass()} self-start`}
        >
          Weitere Aufgaben
        </Link>
      )}
    </div>
  );
}
