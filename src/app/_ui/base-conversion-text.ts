import { BASE_PROTECTED } from "./base-locked";
import type {
  BaseConversionDenied,
  BaseFieldConversion,
  ConvertBaseFieldResult,
} from "@/lib/bases";
import { BASE_FIELD_TYPE_LABELS } from "./field-type-labels";

/** Why the type of a field of a base does not change, for the preview as for the start. */
export function conversionRefusalText(
  result:
    | BaseConversionDenied
    | Exclude<ConvertBaseFieldResult, { status: "started" }>,
): string {
  switch (result.status) {
    case "not_found":
      return "Dieses Feld gibt es hier nicht.";
    case "forbidden":
      return "Dafür fehlt dir die Berechtigung.";
    case "archived":
      return "Die Base ist archiviert.";
    case "locked":
    case "restricted":
      return BASE_PROTECTED[result.status];
    case "same_type":
      return "Das Feld hat diesen Typ schon.";
    case "already_converting":
      return "Die Werte dieses Felds werden gerade umgewandelt. Warte, bis das abgeschlossen ist.";
    case "invalid_first_field":
      return "Vorn steht der Name eines Eintrags. Dafür eignet sich dieser Typ nicht.";
    case "too_many_options":
      return `Dafür bräuchte das Feld mehr als ${result.limit.toLocaleString("de-DE")} Optionen.`;
    case "outdated":
      return "Das Feld wurde inzwischen geändert. Sieh dir die Vorschau noch einmal an.";
    case "unconfirmed":
      return `Inzwischen ${result.notConvertible === 1 ? "lässt sich 1 Wert" : `lassen sich ${result.notConvertible.toLocaleString("de-DE")} Werte`} nicht umwandeln. Sieh dir die Vorschau noch einmal an und bestätige es.`;
    case "not_convertible": {
      const names = result.targets.map((type) => BASE_FIELD_TYPE_LABELS[type]);
      return names.length > 0
        ? `Dieses Feld lässt sich nur in diese Typen umwandeln: ${new Intl.ListFormat("de").format(names)}.`
        : "Dieser Typ lässt sich nicht umwandeln. Lege dafür ein neues Feld an.";
    }
  }
}

const number = (value: number) => value.toLocaleString("de-DE");

/** How far a conversion is, for the window, the list of fields and the headings of a table. */
export function conversionStateText({
  status,
  done,
  total,
}: BaseFieldConversion): string {
  const progress = `${number(done)} von ${number(total)}`;
  return status === "blocked"
    ? `Umwandlung angehalten, ${progress}`
    : `Wird umgewandelt, ${progress}`;
}
