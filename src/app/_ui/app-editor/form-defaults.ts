import type { AppEditorOptions } from "@/lib/apps";

type Table = AppEditorOptions["tables"][number];

/** How many fields a new form asks for, beside those that the table demands. */
const FIRST_FIELDS = 6;

/** The fields of a new form over the table, in its order. */
export function firstFields({ fields }: Table): { fieldId: string }[] {
  const asked = fields.filter((field) => field.asked);
  return asked
    .filter((field, at) => at < FIRST_FIELDS || field.demanded)
    .map(({ id }) => ({ fieldId: id }));
}
