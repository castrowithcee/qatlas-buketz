import type { BaseFieldOption, NumberFormat } from "@/lib/bases";
import type { BaseFieldType, FieldValue } from "@/lib/fields/value";

export const ENTRIES_PER_PAGE = 50;
/** shortcut: 1,000 rows, the browser holds all of them; more once it draws only those in sight. */
export const MAX_PAGES = 20;

/** How a value reads. */
export type ShownAs = {
  type: BaseFieldType;
  format: NumberFormat | null;
  /** The inactive ones too, values can still name them. */
  options: Pick<BaseFieldOption, "id" | "name" | "color" | "active">[];
};

export type EntryField = ShownAs & {
  id: string;
  name: string;
  description: string;
  required: boolean;
  defaultValue: FieldValue;
  /** Of a lookup alone: what it reads, null when the account may not see it. */
  reads: ShownAs | null;
};

export type TablePlace = {
  accountId: string;
  workspaceId: string;
  baseId: string;
  tableId: string;
};
