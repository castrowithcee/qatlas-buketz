import type { FieldType } from "@/lib/fields/value";

/** How wide the column of a custom field is at first, see FrameColumn. */
export const FIELD_WIDTHS: Record<FieldType, number> = {
  text: 224,
  number: 112,
  date: 128,
  checkbox: 112,
  single_select: 144,
  multi_select: 192,
  person: 176,
};
