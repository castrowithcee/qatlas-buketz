import type { FieldType } from "@/lib/fields/value";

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
