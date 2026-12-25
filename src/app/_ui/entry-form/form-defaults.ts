import type { FormTable } from "@/lib/apps";

/** How many fields a new form asks for, beside those that the table demands. */
const FIRST_FIELDS = 6;

/** The fields of a new form over the table, in its order. */
export function firstFields({ fields }: FormTable): { fieldId: string }[] {
  const asked = fields.filter((field) => field.asked);
  return asked
    .filter((field, at) => at < FIRST_FIELDS || field.demanded)
    .map(({ id }) => ({ fieldId: id }));
}
