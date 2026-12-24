"use server";

import { refresh } from "next/cache";
import { z } from "zod";
import { conversionRefusalText } from "@/app/_ui/base-conversion-text";
import { actor } from "@/app/_ui/field-actions";
import type { Actor } from "@/lib/auth/actor";
import {
  convertBaseField,
  getBase,
  getBaseTable,
  listBaseFields,
  previewBaseConversion,
  type BaseConversionPreview,
} from "@/lib/bases";
import { BASE_FIELD_TYPES } from "@/lib/fields/value";
import { missingNotes } from "./[baseId]/tabellen/[tableId]/view-options";

/** The preview with its views in words. */
export type ShownConversion = Omit<BaseConversionPreview, "views"> & {
  views: {
    items: { id: string; name: string; table: string; omits: string[] }[];
    hidden: number;
  };
};

export type ConversionPreviewState =
  | { status: "ok"; preview: ShownConversion }
  | { status: "refused"; message: string };

export type ConversionStartState =
  | { status: "started" }
  /** With a preview when the person has to look and confirm again. */
  | { status: "refused"; message: string; preview?: ShownConversion };

const askedSchema = z.object({
  place: z.object({
    workspaceId: z.string(),
    baseId: z.string(),
    tableId: z.string(),
  }),
  fieldId: z.string(),
  type: z.enum(BASE_FIELD_TYPES),
});
export type ConversionAsked = z.input<typeof askedSchema>;
const startSchema = askedSchema.extend({
  state: z.string(),
  emptied: z.number().int().min(0),
});

const NOT_FOUND = conversionRefusalText({ status: "not_found" });

/** Whether the base belongs to the workspace; everything else the operations check. */
async function whoAsks({ workspaceId, baseId }: ConversionAsked["place"]) {
  const who = await actor();
  const base = await getBase(who, baseId);
  return base?.workspaceId === workspaceId ? who : null;
}

async function shown(
  who: Actor,
  preview: BaseConversionPreview,
): Promise<ShownConversion> {
  const tables = new Map(
    await Promise.all(
      Array.from(
        new Map(
          preview.views.items.map(({ tableId, baseId }) => [tableId, baseId]),
        ),
        async ([tableId, baseId]) => {
          const [table, fields] = await Promise.all([
            getBaseTable(who, baseId, tableId),
            listBaseFields(who, baseId, tableId, { limit: 500, after: null }),
          ]);
          return [
            tableId,
            { name: table?.name ?? "", fields: fields?.items ?? [] },
          ] as const;
        },
      ),
    ),
  );
  return {
    ...preview,
    views: {
      hidden: preview.views.hidden,
      items: preview.views.items.map(({ id, name, tableId, parts }) => ({
        id,
        name,
        table: tables.get(tableId)!.name,
        omits: missingNotes(parts, tables.get(tableId)!.fields),
      })),
    },
  };
}

export async function previewConversionAction(
  input: ConversionAsked,
): Promise<ConversionPreviewState> {
  const parsed = askedSchema.safeParse(input);
  const who = parsed.success && (await whoAsks(parsed.data.place));
  if (!who) return { status: "refused", message: NOT_FOUND };
  const { place, fieldId, type } = parsed.data!;
  const result = await previewBaseConversion(
    who,
    place.baseId,
    place.tableId,
    fieldId,
    type,
  );
  if (result.status !== "ok") {
    // Such as after somebody else has started one.
    refresh();
    return { status: "refused", message: conversionRefusalText(result) };
  }
  return {
    status: "ok",
    preview: await shown(who, result.preview),
  };
}

export async function convertFieldAction(
  input: ConversionAsked & { state: string; emptied: number },
): Promise<ConversionStartState> {
  const parsed = startSchema.safeParse(input);
  const who = parsed.success && (await whoAsks(parsed.data.place));
  if (!who) return { status: "refused", message: NOT_FOUND };
  const { place, fieldId, type, state, emptied } = parsed.data!;
  const result = await convertBaseField(
    who,
    place.baseId,
    place.tableId,
    fieldId,
    { type, state, emptied },
  );
  refresh();
  if (result.status === "started") return { status: "started" };
  const message = conversionRefusalText(result);
  if (result.status !== "outdated" && result.status !== "unconfirmed") {
    return { status: "refused", message };
  }
  const again = await previewConversionAction({ place, fieldId, type });
  return again.status === "ok"
    ? { status: "refused", message, preview: again.preview }
    : again;
}
