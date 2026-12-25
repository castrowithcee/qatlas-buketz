import { notFound } from "next/navigation";
import { Notice } from "@/app/_ui/form";
import { Filters, More, Totals } from "@/app/_ui/page-import/parts";
import type { Actor } from "@/lib/auth/actor";
import {
  BASE_PREVIEW_OUTCOMES,
  listBaseImportFiles,
  listBasePreview,
  type BaseImport,
  type BaseImportFile,
  type BasePreviewItem,
} from "@/lib/import/bases";
import {
  EXCEPTION_TEXTS,
  NOT_IMPORTED_TEXTS,
  OUTCOME_LABELS,
  valueText,
} from "../messages";
import type { Mapping } from "./data";
import { ExecuteForm, type JobRef } from "./forms";

const PAGE_SIZE = 20;
const SHOWN_FILES = 20;
const LOST_STATES: BaseImportFile["state"][] = [
  "missing_file",
  "damaged_file",
  "large_file",
  "unavailable_file",
];
const FILTERS: [string, string][] = [
  ["alle", "Alle"],
  ...BASE_PREVIEW_OUTCOMES.map(
    (outcome) => [outcome, OUTCOME_LABELS[outcome]] as [string, string],
  ),
  ["ausnahmen", "Mit Ausnahmen"],
];

export async function PreviewSection({
  actor,
  job,
  at,
  mapping,
  canManage,
  isArchived,
  filter,
  table,
  after,
}: {
  actor: Actor;
  job: BaseImport;
  at: JobRef;
  mapping: Mapping;
  canManage: boolean;
  isArchived: boolean;
  filter: string;
  /** Id in the source, "" for all. */
  table: string;
  after: number | null;
}) {
  const { summary } = job;
  if (!summary) notFound();
  const shown = FILTERS.find(([id]) => id === filter)?.[0] ?? "alle";
  const own = summary.tables.find((one) => one.table === table);
  const page = await listBasePreview(actor, job.id, {
    limit: PAGE_SIZE,
    after,
    table: own?.table,
    outcome: BASE_PREVIEW_OUTCOMES.find((outcome) => outcome === shown),
    withExceptions: shown === "ausnahmen",
    fields: [
      "number",
      "table",
      "id",
      "title",
      "outcome",
      "changes",
      "exceptions",
    ],
  });
  // It ended since the page was read.
  if (page.status !== "ok") notFound();
  const items = page.items as BasePreviewItem[];
  const href = (params: { filter?: string; t?: string; nach?: number }) => {
    const query = new URLSearchParams();
    const f = params.filter ?? shown;
    const t = params.t ?? own?.table ?? "";
    if (f !== "alle") query.set("filter", f);
    if (t) query.set("t", t);
    if (params.nach) query.set("nach", String(params.nach));
    const text = query.toString();
    return text ? `${at.path}?${text}` : at.path;
  };
  const counts = summary.files;
  const fileTotal = counts
    ? Object.values(counts).reduce((sum, n) => sum + n, 0)
    : 0;
  const lost = counts
    ? LOST_STATES.reduce((sum, state) => sum + counts[state], 0)
    : 0;
  const listed =
    fileTotal > 0
      ? await listBaseImportFiles(actor, job.id, {
          limit: Number.MAX_SAFE_INTEGER,
          after: null,
        })
      : null;
  const files = listed?.status === "ok" ? listed.items : [];
  // By the id in the source and by the one in the base, as changes name them.
  const fileNames = new Map(
    files.flatMap(({ id, fileId, name }) => [
      [id, name] as const,
      ...(fileId ? [[fileId, name] as const] : []),
    ]),
  );
  const lostFiles = files.filter(({ state }) => LOST_STATES.includes(state));
  const notImported = (job.notImported ?? []).map(
    (name) => NOT_IMPORTED_TEXTS[name] ?? name,
  );
  /** Null stands for the description, or with a list for the attached files. */
  const fieldName = (source: string, field: string | null, isList = false) =>
    field === null
      ? isList
        ? "Angehängte Dateien"
        : "Beschreibung"
      : (mapping.entries.find(
          (e) => e.kind === "field" && e.table === source && e.source === field,
        )?.name ?? field);
  // The id of an option counts within its field alone.
  const namesOf = (source: string, field: string | null) =>
    new Map([
      ...mapping.names,
      ...mapping.entries
        .filter(
          (e) => e.kind === "option" && e.table === source && e.field === field,
        )
        .map((e) => [e.source, e.name] as const),
    ]);
  const added = mapping.entries.filter(
    (e) => e.action === "new" && (e.kind === "table" || e.kind === "field"),
  );
  const tableName = (source: string) =>
    summary.tables.find((one) => one.table === source)?.name ?? source;
  const announcement = `Neu angelegt werden ${summary.new} Einträge, Tabellen: ${summary.newTables}, Felder: ${summary.newFields}, Optionen: ${summary.newOptions}. Vorhandene Einträge bleiben, wie sie sind, außer du wählst sie zum Überschreiben.`;

  return (
    <section className="flex min-w-0 flex-col gap-3" aria-label="Vorschau">
      <h3 className="text-base font-semibold">Vorschau</h3>
      {summary.needsManage && !canManage && (
        <Notice tone="error">
          Dieser Import legt neue Tabellen, Felder oder Optionen an. Dafür
          brauchst du das Verwaltungsrecht an der Base.
        </Notice>
      )}
      <div className="flex flex-col gap-3">
        {summary.tables.map((one) => (
          <div key={one.table} className="flex min-w-0 flex-col gap-1">
            <h4 className="text-sm font-semibold wrap-anywhere">{one.name}</h4>
            <Totals
              rows={[
                ["Neu", one.new],
                ["Unverändert", one.same],
                ["Abweichend", one.different],
                ["Nicht übernehmbar", one.invalid],
                ["Ausgelassen", one.skipped],
                ["Ausnahmen", one.exceptions],
              ]}
            />
          </div>
        ))}
      </div>
      {!!summary.newViews && (
        <p className="text-sm">Neue Ansichten: {summary.newViews}</p>
      )}
      {counts && fileTotal > 0 && (
        <div className="flex min-w-0 flex-col gap-1 text-sm">
          <h4 className="font-semibold">Dateien</h4>
          <Totals
            rows={[
              ["Neu", counts.new],
              ["Unverändert", counts.same],
              ["Abweichend", counts.different],
              ["Nicht übernehmbar", lost],
            ]}
          />
          {lostFiles.length > 0 && (
            <ul className="wrap-anywhere">
              {lostFiles.slice(0, SHOWN_FILES).map((file) => (
                <li key={file.number}>
                  {file.name}:{" "}
                  {EXCEPTION_TEXTS[file.state as keyof typeof EXCEPTION_TEXTS]}
                </li>
              ))}
              {lostFiles.length > SHOWN_FILES && (
                <li>Weitere: {lostFiles.length - SHOWN_FILES}</li>
              )}
            </ul>
          )}
        </div>
      )}
      {notImported.length > 0 && (
        <p className="text-sm wrap-anywhere">
          Das enthält die Datei, der Import übernimmt es nicht:{" "}
          {notImported.join(", ")}.
        </p>
      )}
      {summary.needsManage && (
        <details>
          <summary className="min-h-target flex items-center text-sm underline">
            Was an Struktur dazukommt: Tabellen {summary.newTables}, Felder{" "}
            {summary.newFields}, Optionen {summary.newOptions}
          </summary>
          <ul className="flex flex-col gap-1 text-sm wrap-anywhere">
            {added.map((e, n) => (
              <li key={n}>
                {e.kind === "table"
                  ? `Tabelle ${e.newName}`
                  : `Feld ${e.newName} in ${tableName(e.table!)}`}
              </li>
            ))}
          </ul>
        </details>
      )}
      <Filters
        label="Filter der Vorschau"
        filters={FILTERS}
        shown={shown}
        href={(id) => href({ filter: id })}
      />
      {summary.tables.length > 1 && (
        <Filters
          label="Tabelle der Vorschau"
          filters={[
            ["", "Alle Tabellen"],
            ...summary.tables.map(
              (one) => [one.table, one.name] as [string, string],
            ),
          ]}
          shown={own?.table ?? ""}
          href={(id) => href({ t: id })}
        />
      )}
      {items.length === 0 && (
        <p className="text-muted text-sm">Keine Einträge in dieser Auswahl.</p>
      )}
      <ExecuteForm
        {...at}
        canManage={canManage}
        needsManage={summary.needsManage}
        different={summary.different}
        isArchived={isArchived}
        announcement={announcement}
        rows={items.map((item) => ({
          key: JSON.stringify([item.table, item.id]),
          title: item.title,
          different: item.outcome === "different",
          children: (
            <div className="flex min-w-0 flex-col gap-2">
              <h4 className="font-semibold wrap-anywhere">
                {item.title || "Ohne Titel"}
              </h4>
              <p className="text-muted wrap-anywhere">
                {tableName(item.table)}, {OUTCOME_LABELS[item.outcome]}
              </p>
              {item.outcome === "different" && (
                <dl className="flex flex-col gap-2">
                  {item.changes.map((change) => {
                    const isList = Array.isArray(change.newValue);
                    const isFiles =
                      isList &&
                      (change.field === null ||
                        [change.oldValue, change.newValue]
                          .flat()
                          .some((one) =>
                            fileNames.has(
                              typeof one === "object" && one !== null
                                ? (one as { originId: string }).originId
                                : String(one),
                            ),
                          ));
                    const names = isFiles
                      ? fileNames
                      : namesOf(item.table, change.field);
                    const unnamed = isFiles ? "Datei" : undefined;
                    return (
                      <div key={change.field ?? (isList ? "files" : "text")}>
                        <dt className="font-medium wrap-anywhere">
                          {fieldName(item.table, change.field, isList)}
                        </dt>
                        <div className="wrap-anywhere whitespace-pre-wrap">
                          <dd>
                            <span className="text-muted">Alt:</span>{" "}
                            {valueText(change.oldValue, names, unnamed)}
                          </dd>
                          <dd>
                            <span className="text-muted">Neu:</span>{" "}
                            {valueText(change.newValue, names, unnamed)}
                          </dd>
                        </div>
                      </div>
                    );
                  })}
                </dl>
              )}
              {item.exceptions.length > 0 && (
                <ul className="flex flex-col gap-1 wrap-anywhere">
                  {item.exceptions.map((exception, n) => (
                    <li key={n}>
                      {exception.field !== null &&
                        `${fieldName(item.table, exception.field)}: `}
                      {EXCEPTION_TEXTS[exception.reason]}
                      {exception.value !== null && ` (${exception.value})`}
                    </li>
                  ))}
                </ul>
              )}
            </div>
          ),
        }))}
      >
        {after !== null && <More href={href({})}>Zum Anfang</More>}
        {page.next !== null && (
          <More href={href({ nach: page.next })}>Weitere Einträge</More>
        )}
      </ExecuteForm>
    </section>
  );
}
