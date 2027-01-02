import type { ReactNode } from "react";
import type { BaseFieldConversion, NumberFormat } from "@/lib/bases";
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
  conversion?: BaseFieldConversion | null;
  /** What it can be converted to, by default all of its type. */
  targets?: readonly BaseFieldType[];
  /** For a link, a lookup and a hidden formula: what it leads to, in words. */
  detail: string | null;
  /** Of a button. */
  label?: string | null;
  /** Of a button for who may change it: the rule it sets off, null without one. */
  rule?: { sentence: string; active: boolean } | null;
  /** Of a formula, to be read. */
  written?: ReactNode;
  /** Of a formula with the ids of its fields, only for who may change it and sees all of it. */
  formula?: string | null;
  /** Only for who may change them. */
  options: {
    id: string;
    name: string;
    color: Color;
    icon: string | null;
    active: boolean;
    version: number;
  }[];
};

/** Whom the defaults of the fields name, as far as they see the base. All others are searched. */
export type People = { id: string; name: string }[];
export type Place = { workspaceId: string; baseId: string; tableId: string };
