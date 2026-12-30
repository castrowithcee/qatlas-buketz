import { notFound } from "next/navigation";
import type { Actor } from "@/lib/auth/actor";
import {
  listPagePreview,
  type PageImport,
  type PagePreviewFinding,
  type PagePreviewItem,
} from "@/lib/import/pages";
import type { PageImportKind } from "@/lib/import/pages/rules";
import { PREVIEW_OUTCOMES, type PreviewOutcome } from "@/lib/import/rules";
import { getPageView, type PagePlace } from "@/lib/pages";
import { NewPublicNote } from "@/app/_ui/public-mark";
import { DEFAULT_TIME_ZONE } from "@/app/(app)/workspaces/[id]/projekte/[projectId]/aufgaben/values";
import { ExecuteForm, type JobRef } from "./forms";
import {
  BLOCKED_TEXTS,
  CHANGE_LABELS,
  contentErrorText,
  droppedFieldText,
  OUTCOME_LABELS,
} from "./messages";
import { Filters, Findings, More, Skipped, Totals } from "./parts";

const PAGE_SIZE = 50;
const TOP = "Oberste Ebene";

type Query = {
  outcome?: PreviewOutcome;
  finding?: PagePreviewFinding;
  kind?: PageImportKind;
};
const FILTERS: [string, string, Query][] = [
  ["alle", "Alle", {}],
  ["abweichend", "Abweichend", { outcome: "different" }],
  ["in-buketz", "In Buketz geändert", { finding: "changedInBuketz" }],
  ["links", "Links ohne Ziel", { finding: "links" }],
  ["hinweise", "Hinweise", { finding: "notes" }],
  ["fehler", "Fehler", { finding: "error" }],
  ["kommt-nicht", "Kommt nicht mit", { outcome: "invalid" }],
  ["papierkorb", "Im Papierkorb", { outcome: "trashed" }],
  ["neu", "Neu", { outcome: "new" }],
  ["dateien", "Dateien", { kind: "file" }],
];

export async function PreviewSection({
  actor,
  job,
  at,
  labels,
  canOverwrite,
  isArchived,
  filter,
  after,
}: {
  actor: Actor;
  job: PageImport;
  at: JobRef;
  labels: { id: string; name: string }[];
  canOverwrite: boolean;
  isArchived: boolean;
  filter: string;
  after: number | null;
}) {
  const [shown, , query] = FILTERS.find(([id]) => id === filter) ?? FILTERS[0]!;
  const page = await listPagePreview(actor, job.id, {
    ...query,
    limit: PAGE_SIZE,
    after,
    fields: [
      "number",
      "kind",
      "path",
      "parent",
      "title",
      "sourceLabels",
      "labels",
      "droppedFields",
      "outcome",
      "changes",
      "changedInBuketz",
      "isUnfilled",
      "openLinks",
      "openLinkCount",
      "notes",
      "noteCount",
      "error",
      "blockedBy",
    ],
  });
  // It ended since the page was read.
  if (page.status !== "ok" || !job.summary) notFound();
  const items = page.items as PagePreviewItem[];
  const names = await valueNames(actor, at.place, items, labels);
  const href = (params: Record<string, string>) => {
    const text = new URLSearchParams(params).toString();
    return text ? `${at.path}?${text}` : at.path;
  };
  const filterOf = (id: string): Record<string, string> =>
    id === "alle" ? {} : { filter: id };
  const { summary } = job;
  const sum = (outcome: PreviewOutcome) =>
    summary.pages[outcome] + summary.files[outcome];
  const isArchive = job.format === "buketz-page";
  const depths = shown === "alle" ? depthsOf(items, isArchive) : null;
  // Null at the top of the place. A parent that is gone takes nothing.
  const parent = job.parentId
    ? await getPageView(actor, at.place, job.parentId, DEFAULT_TIME_ZONE)
    : null;

  return (
    <section className="flex flex-col gap-3" aria-label="Vorschau">
      <h3 className="text-base font-semibold">Vorschau</h3>
      {(!job.parentId || parent) && (
        <NewPublicNote
          placeId={at.place.id}
          ancestorIds={
            parent ? [...parent.ancestors, parent].map(({ id }) => id) : []
          }
        >
          Die importierten Seiten werden öffentlich lesbar
        </NewPublicNote>
      )}
      <table className="w-full text-left text-sm">
        <thead>
          <tr>
            <th scope="col">Was</th>
            <th scope="col" className="text-right">
              Seiten
            </th>
            <th scope="col" className="text-right">
              Dateien
            </th>
          </tr>
        </thead>
        <tbody>
          {PREVIEW_OUTCOMES.map((outcome) => (
            <tr key={outcome} className="border-control border-t">
              <th scope="row" className="py-1 font-normal">
                {OUTCOME_LABELS[outcome]}
              </th>
              <td className="text-right">{summary.pages[outcome]}</td>
              <td className="text-right">{summary.files[outcome]}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <Totals
        rows={[
          ["In Buketz geändert", summary.changedInBuketz],
          ["Leere Seiten, die Inhalt bekommen", summary.unfilled],
          ["Links ohne Ziel", summary.openLinks],
          isArchive
            ? ["Davon beim Export verborgen", summary.hiddenLinks]
            : ["Davon zu Aufgaben", summary.issueLinks],
          ["Hinweise der Umwandlung", summary.notes],
          ["Seiten und Dateien mit Fehler", summary.errors],
          ["Seiten mit unbekanntem Etikett", summary.unmappedTypes],
          ...(isArchive
            ? [
                [
                  "Seiten mit Feldern, die nicht mitkommen",
                  summary.unmappedFields ?? 0,
                ] as [string, number],
              ]
            : []),
        ]}
      />
      <Skipped skipped={job.skipped} />
      <Filters
        label="Filter der Vorschau"
        filters={FILTERS.map(([id, label]) => [id, label])}
        shown={shown}
        href={(id) => href(filterOf(id))}
      />
      {items.length === 0 && (
        <p className="text-muted text-sm">Nichts in dieser Auswahl.</p>
      )}
      <ExecuteForm
        {...at}
        version={page.version}
        canOverwrite={canOverwrite}
        isArchived={isArchived}
        different={sum("different")}
        rows={items.map((item) => ({
          number: item.number,
          title: item.title,
          different: item.outcome === "different",
          depth: depths?.get(item.number) ?? 0,
          children: <Row item={item} names={names} isArchive={isArchive} />,
        }))}
      >
        {(after !== null || page.next !== null) && (
          <nav aria-label="Seiten der Vorschau" className="flex gap-2">
            {after !== null && (
              <More href={href(filterOf(shown))}>Zum Anfang</More>
            )}
            {page.next !== null && (
              <More
                href={href({ ...filterOf(shown), nach: String(page.next) })}
              >
                Weitere Einträge
              </More>
            )}
          </nav>
        )}
      </ExecuteForm>
    </section>
  );
}

/** How far each page is indented, as far as the shown part tells. */
function depthsOf(items: PagePreviewItem[], isArchive: boolean) {
  const depths = new Map<number, number>();
  for (const { number, kind, path, parent } of items) {
    if (kind !== "page") continue;
    // The path of an archive of pages is an id; parents come before their children.
    const above = parent === null ? undefined : depths.get(parent);
    depths.set(
      number,
      isArchive
        ? above === undefined
          ? 0
          : above + 1
        : path.split("/").length - 1,
    );
  }
  return depths;
}

/** What the ids of labels and parent pages in the differences are called. */
async function valueNames(
  actor: Actor,
  place: PagePlace,
  items: PagePreviewItem[],
  labels: { id: string; name: string }[],
) {
  const names = new Map(labels.map(({ id, name }) => [id, name]));
  const parents = new Set(
    items.flatMap(({ changes }) =>
      changes
        .filter(({ field }) => field === "parent")
        .flatMap(({ oldValue, newValue }) => [oldValue, newValue])
        .filter((id): id is string => typeof id === "string"),
    ),
  );
  for (const id of parents) {
    const page = await getPageView(actor, place, id, DEFAULT_TIME_ZONE);
    if (page) names.set(id, page.title);
  }
  return names;
}

function Row({
  item,
  names,
  isArchive,
}: {
  item: PagePreviewItem;
  names: Map<string, string>;
  isArchive: boolean;
}) {
  const unit = isArchive ? "Baustein" : "Zeile";
  const what = item.kind === "page" ? "Seite" : "Datei";
  const valueText = (field: string, value: unknown, topLevel = TOP) =>
    field === "title"
      ? String(value ?? "")
      : value === null
        ? field === "parent"
          ? topLevel
          : "Keine"
        : String(value)
            .split(",")
            .map((id) => names.get(id) ?? "Unbekannt")
            .join(", ");
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <h4 className="font-semibold [overflow-wrap:anywhere]">{item.title}</h4>
      <p className="text-muted [overflow-wrap:anywhere]">
        {what}, {OUTCOME_LABELS[item.outcome]}
        {item.sourceLabels.length > 0 &&
          `, Etiketten in der Quelle: ${item.sourceLabels.join(", ")}`}
        {item.labels &&
          item.labels.length > 0 &&
          `, bekommt ${valueText("labels", item.labels.join(","))}`}
      </p>
      {!isArchive && (
        <p className="text-muted [overflow-wrap:anywhere]">{item.path}</p>
      )}
      {item.isUnfilled && (
        <p>Diese leere Seite bekommt ihren Inhalt, ohne Überschreiben.</p>
      )}
      {item.changedInBuketz && <p>Wurde in Buketz geändert.</p>}
      {item.changes.length > 0 && (
        <ul className="flex flex-col gap-1 [overflow-wrap:anywhere]">
          {item.changes.map((change) => (
            <li key={change.field}>
              {change.field === "content"
                ? "Inhalt weicht ab."
                : change.field === "customFields"
                  ? "Werte von Feldern weichen ab."
                  : `${CHANGE_LABELS[change.field]}: bisher „${valueText(change.field, change.oldValue)}“, neu „${valueText(change.field, change.newValue, item.parent === null ? TOP : "Eine neue Seite aus diesem Import")}“.`}
              {change.changedInBuketz && " (in Buketz geändert)"}
            </li>
          ))}
        </ul>
      )}
      {item.droppedFields.length > 0 && (
        <ul className="flex flex-col gap-1 [overflow-wrap:anywhere]">
          {item.droppedFields.map((dropped, n) => (
            <li key={n}>{droppedFieldText(dropped)}</li>
          ))}
        </ul>
      )}
      {item.error && <p>{contentErrorText(item.error, unit)}</p>}
      {item.blockedBy && <p>{BLOCKED_TEXTS[item.blockedBy]}</p>}
      <Findings
        notes={item.notes}
        noteCount={item.noteCount}
        links={item.openLinks}
        linkCount={item.openLinkCount}
        unit={unit}
      />
    </div>
  );
}
