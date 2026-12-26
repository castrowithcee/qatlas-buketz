import type { FormTable } from "@/lib/apps";
import { firstFields as firstOf } from "@/lib/apps/format";

/** The fields of a new form over the table, in its order. */
export const firstFields = ({ fields }: FormTable) => firstOf(fields);
