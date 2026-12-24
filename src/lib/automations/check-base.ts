import type { PoolClient } from "pg";
import { checkNewValue } from "@/lib/bases/entries";
import {
  comparedAs,
  isMoment,
  loadOptionIds,
  loadShape,
  type EntryField,
} from "@/lib/bases/entry";
import { checkConditions } from "@/lib/bases/entry-filter";
import { hasOptions, holdsNoValue, isComputed } from "@/lib/fields/value";
import {
  BASE_PLACEHOLDERS,
  type BaseAutomationAction,
  type BaseAutomationTrigger,
} from "./base-rules";
import {
  checkNewTask,
  checkWebhookCall,
  invalid,
  NO_WEBHOOK,
  seesPlace,
  toResult,
  type Checked,
  type InvalidAutomation,
  type Place,
  type StoredTrigger,
} from "./check";
import { isId } from "./rules";

/** Checks what somebody wants a rule of a base to be, with the rights of the acting account. */

const NO_TABLE = "Not a table of this base.";
const NO_FIELD = "Not a field of this table that a rule can use here.";

const isList = ({ type }: EntryField) => type === "link" || type === "file";

/** The fields of a table of the base, null when it has none like that. */
async function loadFields(
  client: PoolClient,
  baseId: string,
  tableId: string,
): Promise<EntryField[] | null> {
  if (!isId(tableId)) return null;
  const { rowCount } = await client.query(
    "SELECT 1 FROM base_table WHERE id = $1 AND base_id = $2",
    [tableId, baseId],
  );
  return rowCount === 1 ? (await loadShape(client, tableId)).fields : null;
}

const fieldIn = (fields: EntryField[], id: string) =>
  fields.find((field) => field.id === id.toLowerCase());

/** Whether the value of the field is in the entry, so that a change of it can be noticed. */
const isWatched = (field: EntryField) =>
  field.type === "formula"
    ? field.kept === true && Boolean(field.result)
    : !isComputed(field.type) && !holdsNoValue(field.type);

async function readTrigger(
  client: PoolClient,
  { placeId }: Place,
  trigger: BaseAutomationTrigger,
): Promise<Checked<StoredTrigger>> {
  const { type } = trigger;
  const fields = await loadFields(client, placeId, trigger.tableId);
  if (!fields) return { message: NO_TABLE };
  const stored = {
    type,
    tableId: trigger.tableId.toLowerCase(),
    field: null,
    comparison: null,
    value: null,
  };
  if (type === "entry.created") return { ok: stored };
  const field = fieldIn(fields, trigger.fieldId);
  if (type === "entry.button_pressed") {
    return field?.type === "button"
      ? { ok: { ...stored, field: field.id } }
      : { message: "Not a button of this table." };
  }
  if (!field || !isWatched(field)) return { message: NO_FIELD };
  const as = comparedAs(field)!;
  if (type === "entry.date_reached") {
    return as.type === "date" && !as.list
      ? { ok: { ...stored, field: field.id } }
      : { message: "Not a field with a day." };
  }
  if (type === "entry.choice_changed" && !hasOptions(field.type)) {
    return { message: "Not a field with options." };
  }
  const comparison =
    (type === "entry.field_changed" && trigger.comparison) || "eq";
  if (trigger.value === undefined) {
    return comparison === "eq"
      ? { ok: { ...stored, field: field.id } }
      : { message: `'${comparison}' needs a value.` };
  }
  if (isList(field) || isMoment(as.type)) {
    return { message: "A change of this field cannot be limited to a value." };
  }
  const checked = checkConditions(
    [{ fieldId: field.id, comparison, values: [trigger.value] }],
    fields,
    await loadOptionIds(client, fields, [field.id]),
  );
  return checked.status === "ok"
    ? {
        ok: {
          ...stored,
          field: field.id,
          comparison,
          value: JSON.stringify(checked.conditions[0]!.values[0]),
        },
      }
    : { message: checked.message };
}

async function readAction(
  client: PoolClient,
  place: Place,
  tableId: string,
  action: BaseAutomationAction,
): Promise<Checked<BaseAutomationAction>> {
  if (action.type === "create_task") {
    return checkNewTask(client, place, action, BASE_PLACEHOLDERS);
  }
  if (action.type === "call_webhook") {
    return checkWebhookCall(client, place, action, "base");
  }
  if (action.type === "notify" && "accountId" in action) {
    const { type, accountId } = action;
    return (await seesPlace(client, place, accountId))
      ? { ok: { type, accountId: accountId.toLowerCase() } }
      : { message: "Only an account that sees this base." };
  }
  const { fields } = await loadShape(client, tableId);
  const field = fieldIn(fields, action.fieldId);
  if (action.type === "notify") {
    return field?.type === "person"
      ? { ok: { type: action.type, fieldId: field.id } }
      : { message: "Not a field with a person." };
  }
  if (
    !field ||
    isComputed(field.type) ||
    holdsNoValue(field.type) ||
    isList(field)
  ) {
    return { message: "Not a field of this table that a rule can set." };
  }
  if (action.value === undefined) return { message: "The value is missing." };
  const checked = await checkNewValue(
    client,
    place.workspaceId,
    tableId,
    field.id,
    action.value,
  );
  return checked.ok
    ? {
        ok: { type: action.type, fieldId: field.id, value: checked.value },
      }
    : { message: checked.message };
}

export const checkBaseTrigger = async (
  client: PoolClient,
  place: Place,
  trigger: BaseAutomationTrigger,
) => toResult("trigger", await readTrigger(client, place, trigger));

/** The table is the one of the trigger. */
export const checkBaseAction = async (
  client: PoolClient,
  place: Place,
  { tableId }: StoredTrigger,
  action: BaseAutomationAction,
) => toResult("action", await readAction(client, place, tableId!, action));

/** As checkReach for a rule of a project. */
export async function checkBaseReach(
  client: PoolClient,
  { placeId }: Place,
  trigger: StoredTrigger,
  action: BaseAutomationAction,
): Promise<InvalidAutomation | null> {
  const fault = async (tried: object) => {
    const { rows } = await client.query<{ fault: string | null }>(
      "SELECT app.own_automation_fault($1::jsonb) AS fault",
      [
        JSON.stringify({
          place_id: placeId,
          table_id: trigger.tableId,
          trigger_type: trigger.type,
          trigger_field: trigger.field,
          trigger_comparison: trigger.comparison,
          action: tried,
        }),
      ],
    );
    return rows[0]!.fault;
  };
  switch (await fault(action)) {
    case null:
      return null;
    case "field_unavailable":
      return invalid((await fault({})) ? "trigger" : "action", NO_FIELD);
    case "webhook_unavailable":
      return invalid("action", NO_WEBHOOK);
    default:
      return invalid(
        "action",
        "You may not create tasks in the project the rule names.",
      );
  }
}
