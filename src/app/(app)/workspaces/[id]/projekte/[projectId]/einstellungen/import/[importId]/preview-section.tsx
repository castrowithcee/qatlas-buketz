import Link from "next/link";
import { notFound } from "next/navigation";
import { buttonClass } from "@/app/_ui/button";
import type { Actor } from "@/lib/auth/actor";
import { projectImportPath } from "@/lib/auth/routes";
import {
  listPreview,
  PREVIEW_OUTCOMES,
  type PreviewItem,
  type TaskImport,
} from "@/lib/import";
import type { Difference } from "@/lib/import/compare";
import type { Reference } from "@/lib/import/links";
import { hasProjectPermission } from "@/lib/permissions";
import { OUTCOME_LABELS } from "../messages";
import {
  changeTexts,
  linkErrorText,
  unmappedText,
  type Names,
} from "../value-text";
import { ExecuteForm } from "./execute-form";
import { loadNames, loadTitles } from "./names";

const PAGE_SIZE = 20;
const FILTERS = [
  ["all", "Alle"],
  ...PREVIEW_OUTCOMES.map((outcome) => [outcome, OUTCOME_LABELS[outcome]]),
  ["unmapped", "Nicht abbildbar"],
] as [string, string][];
// Longer texts are folded away.
const LONG = 200;

const referred = (changes: readonly Difference[]) =>
  changes
    .filter(({ field }) => field === "parent" || field === "blockedBy")
    .flatMap(({ oldValue, newValue }) => [oldValue, newValue].flat())
    .flatMap((value) => (value as Reference | null)?.taskId ?? []);

export async function PreviewSection({
  actor,
  workspaceId,
  projectId,
  job,
  filter,
  after,
}: {
  actor: Actor;
  workspaceId: string;
  projectId: string;
  job: TaskImport;
  filter: string;
  after: number | null;
}) {
  const shown = FILTERS.find(([id]) => id === filter)?.[0] ?? "all";
  const page = await listPreview(actor, job.id, {
    limit: PAGE_SIZE,
    after,
    outcome: PREVIEW_OUTCOMES.find((outcome) => outcome === shown),
    unmapped: shown === "unmapped",
    fields: [
      "number",
      "id",
      "title",
      "outcome",
      "changes",
      "unmapped",
      "errors",
      "comments",
    ],
  });
  // It ended since the page was read.
  if (page.status !== "ok" || !job.summary) notFound();
  const items = page.items as PreviewItem[];
  const canManage = await hasProjectPermission(
    actor,
    projectId,
    "project.manage",
  );
  const known: Names = {
    names: await loadNames(actor, workspaceId, projectId),
    titles: await loadTitles(
      actor,
      items.flatMap(({ changes }) => referred(changes)),
    ),
  };
  const base = projectImportPath(workspaceId, projectId, job.id);
  const href = (params: Record<string, string>) => {
    const query = new URLSearchParams(params).toString();
    return query ? `${base}?${query}` : base;
  };
  const { summary } = job;

  return (
    <section className="flex flex-col gap-3" aria-label="Vorschau">
      <h3 className="text-base font-semibold">Vorschau</h3>
      <dl className="grid grid-cols-2 gap-x-4 gap-y-1 text-sm sm:grid-cols-3">
        {[
          ...PREVIEW_OUTCOMES.map((o) => [OUTCOME_LABELS[o], summary[o]]),
          ["Neue Kommentare", summary.newComments],
          ["Nicht abbildbare Werte", summary.unmapped],
        ].map(([label, count]) => (
          <div key={label} className="flex justify-between gap-2">
            <dt>{label}</dt>
            <dd className="font-semibold">{count}</dd>
          </div>
        ))}
      </dl>
      <nav aria-label="Filter der Vorschau" className="flex flex-wrap gap-2">
        {FILTERS.map(([id, label]) => (
          <Link
            key={id}
            href={href(id === "all" ? {} : { filter: id })}
            scroll={false}
            aria-current={id === shown ? "true" : undefined}
            className={`${buttonClass(id === shown ? "primary" : "secondary")} text-sm`}
          >
            {label}
          </Link>
        ))}
      </nav>
      {items.length === 0 && (
        <p className="text-muted text-sm">Keine Aufgaben in dieser Auswahl.</p>
      )}
      <ExecuteForm
        workspaceId={workspaceId}
        projectId={projectId}
        importId={job.id}
        version={page.version}
        path={base}
        canManage={canManage}
        different={summary.different}
        rows={items.map((item) => ({
          id: item.id,
          title: item.title,
          different: item.outcome === "different",
          children: <Row item={item} known={known} />,
        }))}
      >
        {(after !== null || page.next !== null) && (
          <nav aria-label="Seiten der Vorschau" className="flex gap-2">
            {after !== null && (
              <Link
                href={href(shown === "all" ? {} : { filter: shown })}
                className={`${buttonClass()} text-sm`}
              >
                Zum Anfang
              </Link>
            )}
            {page.next !== null && (
              <Link
                href={href({
                  ...(shown === "all" ? {} : { filter: shown }),
                  nach: String(page.next),
                })}
                className={`${buttonClass()} text-sm`}
              >
                Weitere Aufgaben
              </Link>
            )}
          </nav>
        )}
      </ExecuteForm>
    </section>
  );
}

function Row({ item, known }: { item: PreviewItem; known: Names }) {
  const newComments = item.comments.filter((c) => c.outcome === "new").length;
  return (
    <div className="flex min-w-0 flex-col gap-2">
      <h4 className="font-semibold [overflow-wrap:anywhere]">{item.title}</h4>
      <p className="text-muted">
        Aufgabe {item.number}, {OUTCOME_LABELS[item.outcome]}
        {newComments > 0 && `, neue Kommentare: ${newComments}`}
      </p>
      {item.outcome === "different" && (
        <dl className="flex flex-col gap-2">
          {item.changes.map((change) => {
            const { label, before, after } = changeTexts(change, known);
            const values = (
              <div className="flex flex-col gap-1 [overflow-wrap:anywhere] whitespace-pre-wrap">
                <dd>
                  <span className="text-muted">Bisher:</span> {before}
                </dd>
                <dd>
                  <span className="text-muted">Neu:</span> {after}
                </dd>
              </div>
            );
            return (
              <div key={change.field}>
                <dt className="font-medium">{label}</dt>
                {before.length > LONG || after.length > LONG ? (
                  <details>
                    <summary className="min-h-target flex items-center underline">
                      Bisher und neu anzeigen
                    </summary>
                    {values}
                  </details>
                ) : (
                  values
                )}
              </div>
            );
          })}
        </dl>
      )}
      {item.errors.length + item.unmapped.length > 0 && (
        <ul className="flex flex-col gap-1 [overflow-wrap:anywhere]">
          {item.errors.map((error) => (
            <li key={`${error.code}-${error.field}`}>
              {linkErrorText(error, known)}
            </li>
          ))}
          {item.unmapped.map((value, n) => (
            <li key={n}>Nicht abbildbar, {unmappedText(value, known)}</li>
          ))}
        </ul>
      )}
    </div>
  );
}
