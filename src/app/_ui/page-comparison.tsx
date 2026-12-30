import type { ReactNode } from "react";
import type { PageComparison } from "@/lib/pages/collab";
import type { FieldChanges } from "./page-field-data";
import { withSymbols } from "./symbol-html";

/** What differs between two versions, readable without colour. */

type Row = PageComparison["rows"][number];
type Changed = Exclude<Row, { change: "unchanged" }>;
type Block = Changed["blocks"][number];

const TYPES: Record<string, string> = {
  paragraph: "Absatz",
  heading: "Überschrift",
  bulletList: "Aufzählung",
  orderedList: "Nummerierte Liste",
  taskList: "Checkliste",
  listItem: "Listenpunkt",
  taskItem: "Aufgabenpunkt",
  blockquote: "Zitat",
  codeBlock: "Code",
  table: "Tabelle",
  tableRow: "Tabellenzeile",
  callout: "Hinweiskasten",
  details: "Aufklappbereich",
  columns: "Spalten",
  column: "Spalte",
  horizontalRule: "Trennlinie",
  image: "Bild",
  file: "Datei",
  base: "Base",
  app: "App",
  board: "Board",
  form: "Formular",
  button: "Knopf",
  bookmark: "Lesezeichen",
};
const ATTRIBUTES: Record<string, string> = {
  color: "Farbe",
  background: "Hintergrundfarbe",
  align: "Ausrichtung",
  level: "Ebene",
  start: "Startnummer",
  checked: "Haken",
  language: "Sprache",
  kind: "Art",
  icon: "Symbol",
  width: "Breite",
  colwidth: "Spaltenbreite",
  alt: "Alternativtext",
  caption: "Bildunterschrift",
  href: "Adresse",
  title: "Titel",
  label: "Beschriftung",
};
const WHAT: Record<Block["differs"][number], string> = {
  type: "Art des Bausteins",
  attributes: "Eigenschaften",
  text: "Text",
  format: "Formatierung",
  content: "Inhalt",
};
const CHANGES: Record<Block["change"][number], string> = {
  added: "neu",
  removed: "entfernt",
  moved: "verschoben",
  changed: "geändert",
};

const typeName = (type: string) => TYPES[type] ?? "Baustein";

function describe({ type, change, differs, attributes }: Block): string {
  const details = differs.map((it) =>
    it === "attributes"
      ? `${WHAT[it]}: ${attributes.map((name) => ATTRIBUTES[name] ?? name).join(", ")}`
      : WHAT[it],
  );
  return `${typeName(type)} ${change.map((it) => CHANGES[it]).join(" und ")}${
    details.length > 0 ? ` (${details.join("; ")})` : ""
  }`;
}

const LABELS: Record<Changed["change"], string> = {
  added: "Neu",
  removed: "Entfernt",
  moved: "Verschoben",
  changed: "Geändert",
};

/** Only HTML of the checked converter, as comparePages gives it. */
function Html({ html }: { html: string }) {
  return (
    <div
      className="page-content page-compare"
      dangerouslySetInnerHTML={{ __html: withSymbols(html) }}
    />
  );
}

function ChangedRow({ row }: { row: Changed }) {
  const { change, type, before, after, blocks } = row;
  // A moved block has a row where it was and one where it is.
  const label =
    change !== "moved"
      ? LABELS[change]
      : before !== null
        ? "Verschoben: stand bisher hier"
        : after !== null
          ? "Verschoben: steht jetzt hier"
          : LABELS.moved;
  return (
    <ChangeCard change={change} heading={`${label}: ${typeName(type)}`}>
      {blocks.length > 0 && (
        <ul className="text-muted list-disc pl-5 text-sm">
          {blocks.map((block, index) => (
            <li key={index}>{describe(block)}</li>
          ))}
        </ul>
      )}
      {before === null && after === null && (
        <p className="text-muted text-sm">Inhalt nicht angezeigt.</p>
      )}
      {change === "changed" ? (
        <Sides
          before={before === null ? null : <Html html={before} />}
          after={after === null ? null : <Html html={after} />}
        />
      ) : (
        <Html html={(after ?? before) || ""} />
      )}
    </ChangeCard>
  );
}

/** One changed part of a comparison, of a page or of the text of a task. */
export function ChangeCard({
  change,
  heading,
  children,
}: {
  change: Changed["change"];
  heading: string;
  children: ReactNode;
}) {
  return (
    <li
      data-row={change}
      className="border-control rounded-box flex min-w-0 flex-col gap-1 border p-3"
    >
      <h3 className="text-sm font-semibold">{heading}</h3>
      {children}
    </li>
  );
}

/** A changed part as it was and as it is. */
export function Sides({
  before,
  after,
}: {
  before: ReactNode;
  after: ReactNode;
}) {
  return (
    <>
      {before !== null && (
        <section aria-label="Vorher">
          <h4 className="text-muted text-xs font-medium">Vorher</h4>
          {before}
        </section>
      )}
      {after !== null && (
        <section aria-label="Nachher">
          <h4 className="text-muted text-xs font-medium">Nachher</h4>
          {after}
        </section>
      )}
    </>
  );
}

export function TitleChange({
  title,
}: {
  title: NonNullable<PageComparison["title"]>;
}) {
  return (
    <section
      aria-label="Titel"
      className="border-control rounded-box border p-3"
    >
      <h3 className="text-sm font-semibold">Titel geändert</h3>
      <p className="page-content page-compare">
        {title.map(({ change, text }, index) =>
          change === "added" ? (
            <ins key={index}>{text}</ins>
          ) : change === "removed" ? (
            <del key={index}>{text}</del>
          ) : (
            <span key={index}>{text}</span>
          ),
        )}
      </p>
    </section>
  );
}

const count = (n: number) =>
  n === 1 ? "1 unveränderter Baustein" : `${n} unveränderte Bausteine`;

export const labelChanges = (from: string[], to: string[]) => ({
  removed: from.filter((id) => !to.includes(id)),
  added: to.filter((id) => !from.includes(id)),
});

/** The values of fields that differ, readable by the names of options and people. */
function FieldsChange({ shown, hidden }: FieldChanges) {
  return (
    <section
      aria-label="Eigenschaften"
      className="border-control rounded-box flex flex-col gap-2 border p-3"
    >
      <h3 className="text-sm font-semibold">Eigenschaften geändert</h3>
      {shown.length > 0 && (
        <dl className="flex flex-col gap-2">
          {shown.map(({ name, before, after }, index) => (
            <div key={index}>
              <dt className="text-muted text-sm wrap-anywhere">{name}</dt>
              <dd className="page-content page-compare flex flex-wrap gap-x-2 wrap-anywhere whitespace-pre-wrap">
                {before !== null && <del>{before}</del>}
                {after !== null && <ins>{after}</ins>}
              </dd>
            </div>
          ))}
        </dl>
      )}
      {hidden && (
        <p className="text-muted text-sm">
          {shown.length > 0 ? "Auch Felder" : "Felder"}, die du nicht siehst,
          haben andere Werte.
        </p>
      )}
    </section>
  );
}

export function PageComparisonView({
  comparison: { from, to, title, rows, omitted },
  labelName,
  fields,
}: {
  comparison: PageComparison;
  /** Also of one that is not in use any more. */
  labelName: (id: string) => string;
  fields: FieldChanges;
}) {
  const { removed, added } = labelChanges(from.labels, to.labels);
  const isRelabeled = removed.length > 0 || added.length > 0;
  const hasOtherValues = fields.shown.length > 0 || fields.hidden;
  const isSame =
    !title &&
    !isRelabeled &&
    !hasOtherValues &&
    rows.every(({ change }) => change === "unchanged");
  return (
    <div className="flex min-w-0 flex-col gap-3">
      {title && <TitleChange title={title} />}
      {isRelabeled && (
        <section
          aria-label="Etiketten"
          className="border-control rounded-box border p-3"
        >
          <h3 className="text-sm font-semibold">Etiketten geändert</h3>
          <p className="page-content page-compare flex flex-wrap gap-x-2">
            {removed.map((id) => (
              <del key={id}>{labelName(id)}</del>
            ))}
            {added.map((id) => (
              <ins key={id}>{labelName(id)}</ins>
            ))}
          </p>
        </section>
      )}
      {hasOtherValues && <FieldsChange {...fields} />}
      {omitted > 0 && (
        <p role="status" className="bg-notice-soft rounded-box p-3 text-sm">
          Der Vergleich ist zu groß, um alles zu zeigen. Nicht angezeigte Teile:{" "}
          {omitted}.
        </p>
      )}
      {isSame && (
        <p>
          Am Inhalt, am Titel, an den Etiketten und an den Eigenschaften hat
          sich nichts geändert.
        </p>
      )}
      <ol aria-label="Unterschiede" className="flex min-w-0 flex-col gap-3">
        {rows.map((row, index) =>
          row.change !== "unchanged" ? (
            <ChangedRow key={index} row={row} />
          ) : (
            <li key={index} className="text-muted min-w-0 text-sm">
              {row.html === null ? (
                <p>{count(row.count)}</p>
              ) : (
                <details>
                  <summary className="min-h-target cursor-pointer content-center">
                    {count(row.count)}
                  </summary>
                  <div className="text-fg text-base">
                    <Html html={row.html} />
                  </div>
                </details>
              )}
            </li>
          ),
        )}
      </ol>
    </div>
  );
}
