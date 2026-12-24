import type { NumberFormat } from "@/lib/bases";
import type { Color } from "@/lib/catalogs/rules";
import type { BaseFieldType, FieldValue } from "@/lib/fields/value";

export type ShownField = {
  id: string;
  name: string;
  description: string;
  type: BaseFieldType;
  format: NumberFormat | null;
  required: boolean;
  defaultValue: FieldValue;
  version: number;
  /** For a link, a lookup and a formula: what it leads to or calculates, in words. */
  detail: string | null;
  /** Of a formula with the ids of its fields, only for who may change it and sees all of it. */
  formula?: string | null;
  /** Only for who may change them. */
  options: {
    id: string;
    name: string;
    color: Color;
    active: boolean;
    version: number;
  }[];
};

export type People = { id: string; name: string }[];
export type Place = { workspaceId: string; baseId: string; tableId: string };
