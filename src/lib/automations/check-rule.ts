import type { PoolClient } from "pg";
import type { AnyRule, BaseRule, ProjectRule } from "./as-workflow";
import type { BaseAutomationAction } from "./base-rules";
import {
  checkAction,
  checkReach,
  checkTrigger,
  type InvalidAutomation,
  type Place,
  type StoredTrigger,
} from "./check";
import {
  checkBaseAction,
  checkBaseReach,
  checkBaseTrigger,
} from "./check-base";
import type { AutomationAction } from "./rules";

/** The checks of a rule of either kind, with the rights of the acting account. */

const isOfBase = (rule: AnyRule): rule is BaseRule => "tableId" in rule.trigger;

/** As app.automation has the trigger in its columns. */
function storedOf(trigger: AnyRule["trigger"]): StoredTrigger {
  const { type, tableId, field, fieldId, comparison, value } = trigger as {
    type: string;
    tableId?: string;
    field?: string;
    fieldId?: string;
    comparison?: string;
    value?: unknown;
  };
  return {
    type,
    tableId: tableId ?? null,
    field: field ?? fieldId ?? null,
    comparison:
      tableId === undefined || value === undefined
        ? null
        : (comparison ?? "eq"),
    value: value === undefined ? null : JSON.stringify(value),
  };
}

function triggerOf(stored: StoredTrigger): AnyRule["trigger"] {
  const { type, tableId, field, comparison, value } = stored;
  return {
    type,
    ...(tableId !== null && { tableId }),
    ...(field !== null && { [tableId === null ? "field" : "fieldId"]: field }),
    ...(comparison !== null &&
      type === "entry.field_changed" && { comparison }),
    ...(value !== null && { value: JSON.parse(value) as unknown }),
  } as AnyRule["trigger"];
}

/**
 * The rule in its normal form, or what is wrong with it. `parts` are those that are checked, what stays as it is need
 * not be. `reach`: whether it could act for the acting account, for a rule that is about to run.
 */
export async function checkRule(
  client: PoolClient,
  place: Place,
  rule: AnyRule,
  parts: { trigger: boolean; action: boolean; reach: boolean },
): Promise<{ ok: AnyRule } | InvalidAutomation> {
  const ofBase = isOfBase(rule);
  const trigger = !parts.trigger
    ? { ok: storedOf(rule.trigger) }
    : ofBase
      ? await checkBaseTrigger(client, place, rule.trigger)
      : await checkTrigger(
          client,
          place,
          rule.trigger as ProjectRule["trigger"],
        );
  if ("status" in trigger) return trigger;
  // A part that is hidden is none that the checks let pass.
  const given = rule.action as AutomationAction & BaseAutomationAction;
  const action = !parts.action
    ? { ok: given }
    : ofBase
      ? await checkBaseAction(client, place, trigger.ok, given)
      : await checkAction(client, place, trigger.ok, given);
  if ("status" in action) return action;
  if (parts.reach) {
    const unreachable = await (ofBase ? checkBaseReach : checkReach)(
      client,
      place,
      trigger.ok,
      action.ok as AutomationAction & BaseAutomationAction,
    );
    if (unreachable) return unreachable;
  }
  return {
    ok: {
      trigger: parts.trigger ? triggerOf(trigger.ok) : rule.trigger,
      action: action.ok,
    } as AnyRule,
  };
}
