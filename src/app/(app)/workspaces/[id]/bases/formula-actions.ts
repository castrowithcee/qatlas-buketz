"use server";

import { z } from "zod";
import { actor } from "@/app/_ui/field-actions";
import { getBase, readBaseEntries } from "@/lib/bases";
import {
  getFormulaFields,
  readFormulaValues,
} from "@/lib/bases/formula-editing";
import { MAX_WINDOW_ENTRIES } from "@/lib/bases/rules";
import { hasPlacePermission } from "@/lib/permissions";

/** What the editor of a formula reads while it is open. Null for who may not manage the base. */

type Place = { workspaceId: string; baseId: string; tableId: string };

async function accountIn({ workspaceId, baseId }: Place) {
  const who = await actor();
  const base = await getBase(who, baseId);
  return base?.workspaceId === workspaceId &&
    (await hasPlacePermission("base", who, baseId, "project.manage"))
    ? who
    : null;
}

export async function loadFormulaEditorAction(place: Place) {
  const who = await accountIn(place);
  if (!who) return null;
  const { baseId, tableId } = place;
  const found = await getFormulaFields(who, baseId, tableId);
  if (found.status !== "ok") return null;
  // shortcut: only the first entries can be chosen to try a formula with, a search is for when that is too few.
  const page = await readBaseEntries(who, baseId, tableId, {
    offset: 0,
    limit: MAX_WINDOW_ENTRIES,
  });
  return {
    fields: found.fields,
    entries:
      page.status === "ok"
        ? page.items.map(({ id, name }) => ({ id, name: name ?? "Ohne Namen" }))
        : [],
  };
}

const usesSchema = z
  .array(z.object({ fieldId: z.string(), via: z.array(z.string()).max(20) }))
  .max(500);

export async function readFormulaValuesAction(
  place: Place,
  entryId: string,
  uses: z.input<typeof usesSchema>,
) {
  const parsed = usesSchema.safeParse(uses);
  const who = parsed.success && (await accountIn(place));
  if (!who) return null;
  const found = await readFormulaValues(
    who,
    place.baseId,
    place.tableId,
    String(entryId),
    parsed.data!,
  );
  return found.status === "ok"
    ? { timeZone: found.timeZone, values: found.values }
    : null;
}
