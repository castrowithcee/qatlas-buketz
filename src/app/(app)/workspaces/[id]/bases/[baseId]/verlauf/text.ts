import { actorLabel } from "@/app/_ui/actor";
import { BASE_FIELD_TYPE_LABELS } from "@/app/_ui/field-type-labels";
import type {
  BaseHistoryActor,
  BaseHistoryField,
  BaseHistoryLine,
  BaseHistoryValue,
  BaseUndoKept,
  BaseUndoReason,
} from "@/lib/bases";
import { DEFAULT_TIME_ZONE } from "@/app/(app)/workspaces/[id]/projekte/[projectId]/aufgaben/values";

/** How the history of a base reads. */

export const whoActed = ({
  type,
  tokenName,
  account,
  automation,
  withoutAccount,
}: BaseHistoryActor) =>
  actorLabel({
    ...{ type, tokenName, account, withoutAccount },
    byRule: automation !== null,
  });

export const fieldName = ({ id, name, deleted }: BaseHistoryField) => {
  const shown =
    name ??
    (id === "description"
      ? "Beschreibung"
      : id === "files"
        ? "Anhänge"
        : "Gelöschtes Feld");
  return deleted ? `${shown} (im Papierkorb)` : shown;
};

const MOST_FIELDS = 6;
export function fieldNames(fields: BaseHistoryField[]) {
  const names = fields.slice(0, MOST_FIELDS).map(fieldName);
  const more = fields.length - names.length;
  return names.join(", ") + (more > 0 ? ` und ${more} weitere` : "");
}

export const amount = (count: number) => count.toLocaleString("de-DE");
export const entries = (count: number) =>
  `${amount(count)} ${count === 1 ? "Eintrag" : "Einträge"}`;

const and = (parts: string[]) =>
  parts.length < 2
    ? (parts[0] ?? "")
    : `${parts.slice(0, -1).join(", ")} und ${parts.at(-1)}`;

/** "3 Einträge angelegt, 340 geändert und 2 gelöscht" */
function counted(
  { created, changed, deleted, restored }: BaseHistoryLine,
  createdAs: string,
) {
  const parts = (
    [
      [created, createdAs],
      [changed, "geändert"],
      [deleted, "gelöscht"],
      [restored, "zurückgeholt"],
    ] as const
  ).filter(([count]) => count > 0);
  return and(
    parts.map(([count, verb], at) =>
      at === 0 ? `${entries(count)} ${verb}` : `${amount(count)} ${verb}`,
    ),
  );
}

/** What was done, after the name of who did it. */
export function lineText(line: BaseHistoryLine): string {
  const { kind, conversion, fields } = line;
  if (kind === "conversion" && conversion) {
    const field = fields.find(({ id }) => id === conversion.fieldId);
    const name = field ? `‚${fieldName(field)}‘` : "ein Feld";
    const count = line.changed ? ` (${entries(line.changed)})` : "";
    return `hat ${name} von ${BASE_FIELD_TYPE_LABELS[conversion.from]} zu ${BASE_FIELD_TYPE_LABELS[conversion.to]} umgewandelt${count}`;
  }
  const what = counted(line, kind === "import" ? "importiert" : "angelegt");
  const shown = fields.length > 0 ? `: ${fieldNames(fields)}` : "";
  const before = kind === "undo" ? "hat beim Zurücknehmen " : "hat ";
  return `${before}${what || "nichts Bleibendes geändert"}${shown}`;
}

const moment = new Intl.DateTimeFormat("de-DE", {
  dateStyle: "medium",
  timeStyle: "short",
  timeZone: DEFAULT_TIME_ZONE,
});
export const momentText = (at: string) => moment.format(new Date(at));
const number = new Intl.NumberFormat("de-DE", { maximumFractionDigits: 10 });

function oneText({ type }: BaseHistoryValue, value: string | number | boolean) {
  if (type === "number") return number.format(Number(value));
  if (type === "date") return String(value).split("-").reverse().join(".");
  if (type === "checkbox") return value === true ? "Ja" : "Nein";
  if (type === "created_at" || type === "updated_at") {
    return momentText(String(value));
  }
  return String(value);
}

/** A value as it was, with the names that its options and accounts had. */
export function valueText(value: BaseHistoryValue): string {
  if (value.names) {
    const gone =
      value.type === "person" ? "Gelöschtes Konto" : "Gelöschte Option";
    return value.names.map((name) => name ?? gone).join(", ");
  }
  const text = [value.value]
    .flat()
    .map((one) => oneText(value, one))
    .join(", ");
  return value.cutFrom === null ? text : `${text}…`;
}

const REASONS: Record<BaseUndoReason, string> = {
  changed: "seitdem erneut geändert",
  deleted: "inzwischen im Papierkorb",
  gone: "endgültig gelöscht",
  field_deleted: "das Feld ist gelöscht",
  converted: "das Feld hat inzwischen einen anderen Typ",
  no_permission: "dafür fehlt dir die Berechtigung",
  target_missing: "das Verknüpfte oder die Datei gibt es nicht mehr",
  taken: "der Platz ist inzwischen belegt",
  archived: "die andere Base ist archiviert",
  protected: "die andere Base ist gesperrt",
  invalid: "der alte Wert ist nicht mehr gültig",
};

export function keptText({ entry, field, reason }: BaseUndoKept) {
  if (!entry) return `Einträge, die inzwischen endgültig gelöscht wurden`;
  const where = field ? `, ${fieldName(field)}` : "";
  return `${entry.name ?? "Ohne Namen"}${where}: ${REASONS[reason]}`;
}
