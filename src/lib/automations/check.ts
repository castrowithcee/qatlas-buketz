import type { PoolClient } from "pg";
import { checkFieldFilter, checkFieldValues } from "@/lib/fields";
import { clientHasProjectPermission } from "@/lib/permissions";
import { checkReferences } from "@/lib/tasks";
import {
  checkTitleTemplate,
  customFieldId,
  isId,
  isSettableField,
  isTriggerField,
  readFieldValue,
  type AutomationAction,
  type AutomationTrigger,
} from "./rules";

/** Checks what somebody wants a rule to be, with the rights of the acting account. */

export type InvalidAutomation = {
  status: "invalid";
  field: "trigger" | "action";
  message: string;
};
/** Where the rule is. */
export type Place = { placeId: string; workspaceId: string };
export type Checked<T> = { ok: T } | { message: string };

const NO_FIELD =
  "Not a field of the tasks in this project that a rule can use.";

/** A value for a field that every task has, and that what it refers to can be chosen here. */
async function checkFixedValue(
  client: PoolClient,
  { placeId, workspaceId }: Place,
  field: Parameters<typeof readFieldValue>[0],
  raw: unknown,
): Promise<Checked<unknown>> {
  const value = readFieldValue(field, raw);
  if (value === undefined) return { message: `Not a value for ${field}.` };
  const refused = await checkReferences(
    client,
    workspaceId,
    [placeId],
    { projectId: placeId },
    { [field]: value },
  );
  return refused ? { message: refused.message } : { ok: value };
}

/** The columns of app.automation. A value is JSON, null for none. */
export type StoredTrigger = {
  type: string;
  /** Of a rule of a base alone, like the comparison. */
  tableId: string | null;
  comparison: string | null;
  field: string | null;
  value: string | null;
};

async function readTrigger(
  client: PoolClient,
  place: Place,
  trigger: AutomationTrigger,
): Promise<Checked<Omit<StoredTrigger, "tableId" | "comparison">>> {
  const { type } = trigger;
  if (type !== "task.status_changed" && type !== "task.field_changed") {
    return { ok: { type, field: null, value: null } };
  }
  const { value } = trigger;
  const stored = (field: string | null, checked: Checked<unknown>) =>
    "message" in checked
      ? checked
      : { ok: { type, field, value: JSON.stringify(checked.ok) } };
  if (type === "task.status_changed") {
    return value === undefined
      ? { ok: { type, field: null, value: null } }
      : stored(null, await checkFixedValue(client, place, "status", value));
  }
  const { field } = trigger;
  const id = customFieldId(field);
  if (id !== null) {
    // As in a filter, a single one of several options.
    const checked = await checkFieldFilter(
      client,
      { projectId: place.placeId },
      { [id]: [value ?? null] },
    );
    if (checked.status === "invalid") return { message: checked.message };
    const name = `customFields.${id}`;
    return value === undefined
      ? { ok: { type, field: name, value: null } }
      : stored(name, { ok: checked.filters[0]!.values[0] });
  }
  if (!isTriggerField(field)) return { message: NO_FIELD };
  if (value === undefined) return { ok: { type, field, value: null } };
  if (
    value === null &&
    ["type", "labels", "assignee", "agent", "planned", "deadline"].includes(
      field,
    )
  ) {
    return stored(field, { ok: null });
  }
  if (!isSettableField(field)) {
    return { message: `A change of ${field} cannot be limited to a value.` };
  }
  if (field !== "labels") {
    return stored(field, await checkFixedValue(client, place, field, value));
  }
  const label = await checkFixedValue(client, place, field, [value]);
  return stored(
    field,
    "message" in label ? label : { ok: (label.ok as string[])[0] },
  );
}

/** What is the same for a rule of a project and of a base. */
export async function checkNewTask(
  client: PoolClient,
  { workspaceId }: Place,
  {
    type,
    projectId,
    title,
  }: { type: "create_task"; projectId: string; title: string },
  placeholders?: readonly string[],
): Promise<Checked<{ type: "create_task"; projectId: string; title: string }>> {
  const found = isId(projectId)
    ? await client.query(
        "SELECT 1 FROM project WHERE id = $1 AND workspace_id = $2 AND archived_at IS NULL",
        [projectId, workspaceId],
      )
    : null;
  if (
    !found?.rows[0] ||
    !(await clientHasProjectPermission(client, projectId, "project.edit"))
  ) {
    return {
      message:
        "Only a project of this workspace in which you may create tasks.",
    };
  }
  const checked = checkTitleTemplate(title, placeholders);
  return "message" in checked
    ? checked
    : {
        ok: { type, projectId: projectId.toLowerCase(), title: checked.title },
      };
}

export async function seesPlace(
  client: PoolClient,
  { placeId }: Place,
  accountId: string,
): Promise<boolean> {
  if (!isId(accountId)) return false;
  const { rowCount } = await client.query(
    "SELECT 1 WHERE $1::uuid IN (SELECT app.accounts_with_permission($2, 'project.view'))",
    [accountId, placeId],
  );
  return rowCount === 1;
}

export async function checkWebhookCall(
  client: PoolClient,
  { placeId }: Place,
  { type, webhookId }: Extract<AutomationAction, { type: "call_webhook" }>,
  where: "project" | "base",
): Promise<Checked<{ type: "call_webhook"; webhookId: string }>> {
  const found = isId(webhookId)
    ? await client.query(
        "SELECT 1 FROM webhook WHERE id = $1 AND COALESCE(project_id, base_id) = $2",
        [webhookId, placeId],
      )
    : null;
  return found?.rows[0]
    ? { ok: { type, webhookId: webhookId.toLowerCase() } }
    : { message: `Not a webhook of this ${where}.` };
}
/** Of a rule for which app.automation_fault finds webhook_unavailable. */
export const NO_WEBHOOK = "The webhook does not exist any more.";

async function readAction(
  client: PoolClient,
  place: Place,
  action: AutomationAction,
): Promise<Checked<AutomationAction>> {
  switch (action.type) {
    case "set_field": {
      const { type, field, value } = action;
      if (value === undefined) return { message: "The value is missing." };
      const id = customFieldId(field);
      if (id !== null) {
        const checked = await checkFieldValues(client, {
          workspaceId: place.workspaceId,
          projectIds: [place.placeId],
          target: "task",
          values: { [id]: value },
          current: {},
        });
        if (checked.status === "invalid") return { message: checked.message };
        return {
          ok: {
            type,
            field: `customFields.${id}`,
            // Nothing changes for a value that means none.
            value: checked.changes[0]?.value ?? null,
          },
        };
      }
      if (!isSettableField(field)) return { message: NO_FIELD };
      const checked = await checkFixedValue(client, place, field, value);
      return "message" in checked
        ? checked
        : { ok: { type, field, value: checked.ok } };
    }
    case "create_task":
      return checkNewTask(client, place, action);
    case "notify": {
      const { type, accountId } = action;
      if (accountId === null) return { ok: { type, accountId } };
      return (await seesPlace(client, place, accountId))
        ? { ok: { type, accountId: accountId.toLowerCase() } }
        : { message: "Only an account that sees this project." };
    }
    case "call_webhook":
      return checkWebhookCall(client, place, action, "project");
  }
}

export const invalid = (
  field: InvalidAutomation["field"],
  message: string,
): InvalidAutomation => ({ status: "invalid", field, message });
export const toResult = <T>(
  field: InvalidAutomation["field"],
  checked: Checked<T>,
): { ok: T } | InvalidAutomation =>
  "message" in checked ? invalid(field, checked.message) : checked;

export async function checkTrigger(
  client: PoolClient,
  place: Place,
  trigger: AutomationTrigger,
): Promise<{ ok: StoredTrigger } | InvalidAutomation> {
  const checked = toResult(
    "trigger",
    await readTrigger(client, place, trigger),
  );
  return "ok" in checked
    ? { ok: { ...checked.ok, tableId: null, comparison: null } }
    : checked;
}

export const checkAction = async (
  client: PoolClient,
  place: Place,
  _trigger: StoredTrigger,
  action: AutomationAction,
) => toResult("action", await readAction(client, place, action));

/**
 * Whether the rule could act for the acting account, for one that is about to be active: a part that
 * stays was chosen by somebody else, or at another time.
 */
export async function checkReach(
  client: PoolClient,
  { placeId }: Place,
  { field }: StoredTrigger,
  action: AutomationAction,
): Promise<InvalidAutomation | null> {
  const { rows } = await client.query<{ fault: string | null }>(
    "SELECT app.own_automation_fault($1, $2, $3) AS fault",
    [placeId, field, JSON.stringify(action)],
  );
  switch (rows[0]!.fault) {
    case null:
      return null;
    case "field_unavailable": {
      const alone = await client.query<{ fault: string | null }>(
        "SELECT app.own_automation_fault($1, $2, '{}') AS fault",
        [placeId, field],
      );
      return invalid(alone.rows[0]!.fault ? "trigger" : "action", NO_FIELD);
    }
    case "webhook_unavailable":
      return invalid("action", NO_WEBHOOK);
    default:
      return invalid(
        "action",
        "You may not create tasks in the project the rule names.",
      );
  }
}
