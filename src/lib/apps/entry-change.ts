import type { Actor } from "@/lib/auth/actor";
import {
  checkValues,
  type CheckedField,
  type Rules,
} from "@/lib/bases/entries";
import {
  calculateSources,
  queueCalculation,
} from "@/lib/bases/formula-results";
import type { FormulaSources } from "@/lib/bases/formula-values";
import { changingBase, UUID } from "@/lib/bases/shared";
import { withActingAccount } from "@/lib/db";
import type { FieldValues } from "@/lib/fields/values";
import { recordChanges } from "@/lib/sync";
import {
  isAppPlace,
  selectAppEntry,
  type AppEntry,
  type AppPlace,
} from "./entries";
import { isStateOf, type ToldValues } from "./entry-state";

/**
 * Changing entries through an app. The database decides whether the account may, at which entries and in which fields,
 * see app.change_app_entry, and keeps all of that as it is until the end of the transaction. The values are checked as in
 * the base itself. What it takes for that stays here: whoever uses the app hears of nothing that the app does not show.
 */

export type AppEntryChange = {
  /** Of the entry, as it was read. */
  state: string;
  /** By field id, null for an empty one. Fields that are not named stay as they are. */
  values: Record<string, unknown>;
};

export type ChangeAppEntryResult =
  /** Null when the page or view does not show the entry any more. */
  | { status: "changed"; entry: AppEntry | null }
  /** forbidden: the account only reads in this app, for now or at all. */
  | { status: "not_found" | "forbidden" }
  | { status: "invalid_value"; fieldId: string; message: string }
  /** Somebody else changed one of the fields. Nothing was written, and the entry is as it is now. */
  | { status: "conflict"; entry: AppEntry };

type Refused = { refused: "not_found" | "forbidden" };
type Held = {
  fields: Omit<CheckedField, "multiple" | "defaultValue">[];
  options: Record<string, string[]>;
  doc: FieldValues;
  pending: string[];
  told: ToldValues;
};
type Written = {
  workspaceId: string;
  baseId: string;
  version: number;
  written: boolean;
  sources: FormulaSources[] | null;
};

/** The same for a field that is only read, one that is held back and one that does not exist. */
const NOT_HERE = "Not a field that can be changed here.";
const NOT_OFFERED =
  "Expected the id of your own account, or of one that the entries here already have in this field.";

export function changeAppEntry(
  actor: Actor,
  place: AppPlace,
  entryId: string,
  change: AppEntryChange,
): Promise<ChangeAppEntryResult> {
  if (!isAppPlace(place) || !UUID.test(entryId)) {
    return Promise.resolve({ status: "not_found" });
  }
  const { appId, pageId, blockId } = place;
  const where = [appId, pageId, blockId, entryId];
  const changing = changingBase<ChangeAppEntryResult>(actor, async (client) => {
    const { rows: holds } = await client.query<{ held: Held | Refused }>(
      "SELECT app.hold_app_entry($1, $2, $3, $4) AS held",
      where,
    );
    const { held } = holds[0]!;
    if ("refused" in held) return { status: held.refused };

    const fields = new Map(
      held.fields.map((field) => [
        field.id,
        { ...field, multiple: null, defaultValue: null },
      ]),
    );
    const named = Object.keys(change.values);
    const wrong = named.find((id) => !fields.has(id.toLowerCase()));
    if (wrong !== undefined) {
      return { status: "invalid_value", fieldId: wrong, message: NOT_HERE };
    }
    const ids = named.map((id) => id.toLowerCase());
    if (!isStateOf(change.state, place, entryId, ids, held.told)) {
      const entry = await selectAppEntry(client, place, entryId);
      return entry ? { status: "conflict", entry } : { status: "not_found" };
    }
    const rules: Rules = {
      fields,
      optionIds: new Map(
        Object.entries(held.options).map(([id, known]) => [id, new Set(known)]),
      ),
      // Whom the field takes is up to the database, which finds the entries that name them.
      accountIds: new Set(
        Object.values(change.values).flatMap((value) =>
          typeof value === "string" && UUID.test(value)
            ? [value.toLowerCase()]
            : [],
        ),
      ),
    };
    const checked = checkValues(
      rules,
      change.values,
      held.doc,
      new Set(held.pending),
    );
    if (checked.status === "invalid_value") {
      const { fieldId } = checked;
      return fields.get(fieldId.toLowerCase())?.type === "person" &&
        change.values[fieldId] !== null
        ? { ...checked, message: NOT_OFFERED }
        : checked;
    }
    if (checked.status !== "ok") throw new Error("Only values are checked");

    const { rows } = await client.query<{
      result: Written | Refused | { refused: "person"; field: string };
    }>("SELECT app.change_app_entry($1, $2, $3, $4, $5::jsonb) AS result", [
      ...where,
      JSON.stringify(checked.values),
    ]);
    const { result } = rows[0]!;
    if ("refused" in result) {
      return result.refused === "person"
        ? {
            status: "invalid_value",
            fieldId: result.field,
            message: NOT_OFFERED,
          }
        : { status: result.refused };
    }
    const { workspaceId, baseId, version, written, sources } = result;
    const calculated = await calculateSources(
      sources ?? [],
      (tableId, revision, results) =>
        client.query(
          "SELECT app.keep_app_results($1, $2, $3, $4::jsonb) AS written",
          [appId, tableId, revision, results],
        ),
    );
    for (const { tableId, isAll } of calculated) {
      if (!isAll) await queueCalculation(client, tableId, "0 seconds");
    }
    const entry = await selectAppEntry(client, place, entryId);
    if (written) {
      await recordChanges(
        client,
        {
          workspaceId,
          projectId: baseId,
          objectType: "base_entry",
          kind: "upsert",
        },
        [{ id: entryId.toLowerCase(), version }],
      );
    }
    return { status: "changed", entry: entry ?? null };
  });
  // Protected just now. From then on the app is only read, see app.app_access.
  return changing.then((result) =>
    result.status === "locked" || result.status === "restricted"
      ? { status: "forbidden" }
      : result,
  );
}

/** What a page or view shows of the entry now, as after a change. */
export async function getChangedAppEntry(
  actor: Actor,
  place: AppPlace,
  entryId: string,
): Promise<{ status: "ok"; entry: AppEntry | null } | { status: "not_found" }> {
  const entry = await withActingAccount(actor, (client) =>
    selectAppEntry(client, place, entryId),
  );
  return entry === undefined
    ? { status: "not_found" }
    : { status: "ok", entry };
}
