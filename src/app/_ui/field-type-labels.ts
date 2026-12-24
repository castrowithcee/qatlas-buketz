import type { BaseFieldType, FieldType } from "@/lib/fields/value";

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
  link: "Verknüpfung",
};
