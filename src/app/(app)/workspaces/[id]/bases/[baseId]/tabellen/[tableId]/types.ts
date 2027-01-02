import type {
  BaseFieldConversion,
  BaseFieldOption,
  NumberFormat,
} from "@/lib/bases";
import type { EntryField as ComparedField } from "@/lib/bases/entry";
import type { BaseFieldType, FieldValue } from "@/lib/fields/value";

/** How a value reads. */
export type ShownAs = {
  type: BaseFieldType;
  format: NumberFormat | null;
  /** The inactive ones too, values can still name them. */
  options: (Pick<BaseFieldOption, "id" | "name" | "color" | "active"> & {
    icon?: string | null;
  })[];
};

export type EntryField = ShownAs & {
  id: string;
  name: string;
  description: string;
  required: boolean;
  defaultValue: FieldValue;
  /**
   * Of a lookup what it reads, of a formula what its values are, null when the account may not see it and
   * for every other type.
   */
  reads: ShownAs | null;
  /** What a lookup or a formula is compared, sorted and grouped as, null of something hidden. */
  lookup?: ComparedField["lookup"];
  result?: ComparedField["result"];
  /** Of a formula whether its values are kept, so that they can wait to be calculated. */
  isKept?: boolean;
  conversion?: BaseFieldConversion | null;
  /** Something that it depends on is deleted. */
  lacks?: boolean;
  /** Of a button. */
  label?: string | null;
  /** Of a button: whether pressing it does something now. */
  usable?: boolean | null;
};

/** How what a field holds reads. Null for a lookup or a formula of something hidden. */
export const shownAs = (field: EntryField): ShownAs | null =>
  field.type === "lookup" || field.type === "formula" ? field.reads : field;

export type TablePlace = {
  accountId: string;
  workspaceId: string;
  baseId: string;
  tableId: string;
};
