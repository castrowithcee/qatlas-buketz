import {
  APP_TEMPLATES,
  type AppTemplate,
  type OfferedTable,
  type TemplateLack,
} from "@/lib/apps/format";
import { Select } from "../choice";

/** What a page begins with. tableId is kept for the empty page, too, in case of another choice. */
export type TemplateChosen = { template: AppTemplate; tableId?: string };

const LABELS: Record<AppTemplate, { label: string; description: string }> = {
  details: {
    label: "Liste mit Details",
    description: "Links die Einträge, rechts der gewählte.",
  },
  dashboard: {
    label: "Dashboard",
    description: "Kennzahlen, ein Diagramm und eine Liste.",
  },
  gallery: { label: "Galerie", description: "Karten mit Bild." },
  board: { label: "Kanban", description: "Karten in Spalten." },
  form: { label: "Formular", description: "Neue Einträge erfassen." },
  empty: { label: "Leere Seite", description: "Frei anordnen." },
};
const LACKS: Record<TemplateLack, string> = {
  image: "fehlt ein Feld vom Typ Datei für die Bilder.",
  lanes: "fehlt ein Feld vom Typ Einfachauswahl oder Person für die Spalten.",
};
/** Why there is no page, or no app, from a template. */
export const TEMPLATE_FAILURES = {
  unknown_table: "Diese Tabelle gibt es nicht mehr. Wähle eine andere.",
  unfit_table:
    "Der Tabelle fehlt inzwischen ein Feld, das diese Vorlage braucht. Wähle eine andere Vorlage.",
  archived: "Die Base ist archiviert.",
  locked:
    "Die Base ist gesperrt, und diese Vorlage braucht darin neue Ansichten. Entsperre die Base zuerst, oder beginne mit „Liste mit Details“.",
  restricted:
    "Die Base dürfen nur bestimmte Personen bearbeiten, und diese Vorlage braucht darin neue Ansichten. Beginne mit „Liste mit Details“, oder frag einen Verwalter der Base.",
  forbidden: "Du darfst das in dieser Base nicht mehr.",
  signed_out: "Du bist abgemeldet. Melde dich an und versuche es noch einmal.",
  failed: "Das ließ sich nicht anlegen. Prüfe den Namen.",
};

export const startChoice = ([first]: OfferedTable[]): TemplateChosen =>
  first ? { template: "details", tableId: first.id } : { template: "empty" };

/** The choice as the tables are by now: one that is gone gives way to the first. */
export function settledChoice(
  { template, tableId }: TemplateChosen,
  tables: OfferedTable[],
): TemplateChosen {
  const table = tables.find(({ id }) => id === tableId) ?? tables[0];
  if (!table) return { template: "empty" };
  return {
    template: table.lacks[template] ? "details" : template,
    tableId: table.id,
  };
}

export function TemplateChoice({
  legend,
  tables,
  choice,
  onChange,
}: {
  legend: string;
  tables: OfferedTable[];
  choice: TemplateChosen;
  onChange: (choice: TemplateChosen) => void;
}) {
  const { template, tableId } = settledChoice(choice, tables);
  const table = tables.find(({ id }) => id === tableId);
  const whyNot = (one: AppTemplate) => {
    if (one === "empty") return null;
    if (!table) return "Die Base hat noch keine Tabelle.";
    const lack = table.lacks[one];
    return lack ? `In „${table.name}“ ${LACKS[lack]}` : null;
  };
  return (
    <>
      <fieldset className="flex min-w-0 flex-col gap-1 text-sm">
        <legend className="mb-1">{legend}</legend>
        {APP_TEMPLATES.map((one) => {
          const reason = whyNot(one);
          const { label, description } = LABELS[one];
          return (
            <label key={one} className="min-h-target flex items-center gap-3">
              <input
                type="radio"
                name="template"
                className="accent-accent size-5 min-h-0 min-w-0 shrink-0"
                checked={one === template}
                disabled={reason !== null}
                onChange={() => onChange({ template: one, tableId })}
              />
              <span className="flex min-w-0 flex-col">
                <span className={`font-semibold ${reason ? "text-muted" : ""}`}>
                  {label}
                </span>
                <span className="text-muted wrap-anywhere">
                  {reason ?? description}
                </span>
              </span>
            </label>
          );
        })}
      </fieldset>
      {template !== "empty" && table && (
        <Select
          label="Tabelle"
          options={tables}
          value={table.id}
          onChange={({ target }) =>
            onChange(settledChoice({ template, tableId: target.value }, tables))
          }
        />
      )}
    </>
  );
}
