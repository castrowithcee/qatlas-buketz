import type { AppEditorOptions } from "@/lib/apps";
import { firstFields as firstOf } from "@/lib/apps/format";

type Table = AppEditorOptions["tables"][number];

/** The fields of a new form over the table, in its order. */
export const firstFields = ({ fields }: Table) => firstOf(fields);
