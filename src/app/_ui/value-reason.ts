import {
  EMAIL_VALUE_MAX_LENGTH,
  LONG_TEXT_VALUE_MAX_LENGTH,
  MAX_ENTRY_FILES,
  TEXT_VALUE_MAX_LENGTH,
  URL_VALUE_MAX_LENGTH,
  type BaseFieldType,
} from "@/lib/fields/value";

const atMost = (length: number) =>
  `Hier sind höchstens ${length.toLocaleString("de-DE")} Zeichen möglich.`;
const EXPECTED: Partial<Record<BaseFieldType, string>> = {
  text: atMost(TEXT_VALUE_MAX_LENGTH),
  long_text: atMost(LONG_TEXT_VALUE_MAX_LENGTH),
  url: `Eine Adresse beginnt mit https:// oder http:// und hat höchstens ${URL_VALUE_MAX_LENGTH.toLocaleString("de-DE")} Zeichen.`,
  email: `Das ist keine E-Mail-Adresse mit höchstens ${EMAIL_VALUE_MAX_LENGTH} Zeichen.`,
  number: "Das ist keine Zahl.",
  date: "Dieses Datum gibt es nicht.",
  file: `Hier sind höchstens ${MAX_ENTRY_FILES} Dateien möglich, auch verborgene und solche im Papierkorb zählen. Wählen kannst du nur Dateien, die du sehen darfst.`,
  single_select: "Diese Option gibt es nicht mehr. Wähle eine andere.",
  multi_select: "Eine dieser Optionen gibt es nicht mehr. Prüfe die Auswahl.",
  link: "Ein gewählter Eintrag lässt sich hier nicht verknüpfen. Wähle einen anderen.",
  person: "Diese Person gehört nicht mehr zum Workspace. Wähle eine andere.",
};

/** Why a value cannot be stored in a field of a base. */
export function valueReason(type: BaseFieldType, texts: string[] = []): string {
  const expected = texts.some((one) => one.trim() !== "")
    ? EXPECTED[type]
    : "Dieses Feld ist Pflicht und darf nicht leer sein.";
  return expected ?? "Dieser Wert passt nicht.";
}
