import { encode } from "@toon-format/toon";
import { z } from "zod";
import { valueField } from "@/lib/api/custom-fields";
import type { ApiErrorBody } from "@/lib/api/errors";
import { id, type Row } from "./params";
import { refusedRow } from "./task-batch-tool";
import { defineTool } from "./tool";

/** So many that the answer fits also when each of them is refused. */
const MOST = 100;

/** Ids and which parts belong together are checked by the API for each entry, so that a wrong one does not stop the others. */
const item = z.strictObject({
  entry: z.string().optional(),
  version: z.int().min(1).optional(),
  values: z.record(z.string(), valueField).optional(),
  description: z
    .union([
      z.string(),
      z.strictObject({ text: z.string(), revision: z.int().min(0) }),
    ])
    .optional(),
});

type Result = {
  index: number;
  id?: string;
  version?: number;
  error?: ApiErrorBody["error"];
};

export const saveEntries = defineTool({
  name: "save_base_entries",
  title: "Create or change many entries of a table",
  effect: "destructive",
  needs: { bases: "edit" },
  description: `Creates and changes up to ${MOST} entries of one table in one call, each counts as one change in the limit. An item without entry creates one, behind all others and in this order. An item with entry changes that one and needs the version you read. values are those of create_base_entry and update_base_entry. A description is a text for a new entry and {text, revision} for a change, with the descriptionRevision you read as revision. An item that is refused does not stop the others. The answer names id and new version by n, the position in entries, and why others were refused: correct those in a new call with a new idempotencyKey, after version_conflict or block_conflict with the entry read again. When the call fails as a whole, nothing was written.`,
  input: z.strictObject({
    base: id("Id of the base."),
    table: id("Id of the table."),
    entries: z.array(item).min(1).max(MOST).meta({
      description: "The entries. values go by field id, see describe_base.",
    }),
  }),
  run: async (api, { base, table, entries }) => {
    const { results } = await api.read<{ results: Result[] }>("writeEntries", {
      params: { baseId: base, tableId: table },
      body: {
        entries: entries.map(({ entry, description, ...rest }) => ({
          ...rest,
          ...(entry !== undefined && { id: entry }),
          ...(typeof description === "object"
            ? {
                description: description.text,
                descriptionRevision: description.revision,
              }
            : { description }),
        })),
      },
    });
    const done: Row[] = [];
    const refused: Row[] = [];
    for (const { index, id, version, error } of results) {
      const n = index + 1;
      if (!error) done.push({ n, id, version });
      else refused.push(refusedRow(n, "entry", entries[index]!.entry, error));
    }
    return {
      text: encode({
        written: done.length,
        ...(done.length > 0 && { entries: done }),
        ...(refused.length > 0 && { refused }),
      }),
    };
  },
});
