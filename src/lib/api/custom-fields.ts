import { z } from "zod";

/** Values of custom fields in the contracts of whatever carries them. */

export const valueField = z
  .union([z.string(), z.number(), z.boolean(), z.array(z.string())])
  .nullable();

export const customFieldsSchema = z.record(z.uuid(), valueField).meta({
  description:
    "Values of the custom fields by fieldId: text, date as YYYY-MM-DD, option id or account id as string, number, boolean, or a list of option ids. A field that is missing here is empty, which differs from 0 and false.",
});
export const customFieldsChangeSchema = z
  .record(z.uuid(), valueField)
  .optional()
  .meta({
    description:
      "New values by fieldId, null empties a field. Fields that are not named stay as they are. A value that is not changed can stay, even if its option became inactive.",
  });
