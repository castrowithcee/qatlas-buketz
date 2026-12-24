import type { BaseFieldType, FieldType } from "@/lib/fields/value";
import type { IconName } from "./icons";

// Not in field-admin.tsx: a server component gets no values out of a client module.
export const FIELD_TYPE_LABELS: Record<FieldType, string> = {
  text: "Text",
  number: "Zahl",
  date: "Datum",
  checkbox: "Ja/Nein",
  single_select: "Einfachauswahl",
  multi_select: "Mehrfachauswahl",
  person: "Person",
};

export const BASE_FIELD_TYPE_LABELS: Record<BaseFieldType, string> = {
  ...FIELD_TYPE_LABELS,
  long_text: "Langer Text",
  url: "Link",
  email: "E-Mail",
  created_at: "Angelegt am",
  updated_at: "Geändert am",
  created_by: "Angelegt von",
  updated_by: "Geändert von",
  lookup: "Wert aus Verknüpfung",
  formula: "Formel",
  link: "Verknüpfung",
  file: "Datei",
  button: "Knopf",
};

export const BASE_FIELD_TYPE_ICONS: Record<BaseFieldType, IconName> = {
  text: "text",
  long_text: "file",
  number: "hash",
  date: "calendar",
  checkbox: "taskDone",
  single_select: "tag",
  multi_select: "tasks",
  person: "account",
  url: "globe",
  email: "mail",
  created_at: "clock",
  updated_at: "clock",
  created_by: "account",
  updated_by: "account",
  link: "link",
  lookup: "lookup",
  formula: "formula",
  file: "files",
  button: "button",
};
