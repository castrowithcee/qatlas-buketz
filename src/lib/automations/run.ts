import type { PoolClient } from "pg";
import { accountActor, type Actor } from "@/lib/auth/actor";
import { changeBaseEntry, type WriteBaseEntryResult } from "@/lib/bases";
import { query, withSharedTransaction } from "@/lib/db";
import { errorFields, log } from "@/lib/log";
import { changeTask, createTask, type ChangeTaskResult } from "@/lib/tasks";
import { selectInTaskLists } from "@/lib/tasks/lists";
import type { BaseAutomationAction, BaseFailureReason } from "./base-rules";
import {
  customFieldId,
  fillTitle,
  type AutomationAction,
  type FailureReason,
} from "./rules";

/**
 * Carrying out what rules wait for, for the worker. A run acts as the account of its rule, through the
 * same operations as a person. What it does and its result are one transaction: after a crash in between
 * nothing has happened, and it is done once more. app.begin_automation_run names the rule to that
 * transaction, so that nothing it does sets off another rule and the history knows who it was.
 */

/** The action cannot be done, now or later. Rolls back what it may have done. */
class Refused extends Error {
  constructor(readonly reason: FailureReason | BaseFailureReason) {
    super(reason);
  }
}

type Begun = {
  /** Of the task or the entry. */
  objectId: string;
  title: string;
  placeId: string;
  placeName: string;
  day: string;
} & (
  | { tableId: null; action: AutomationAction }
  | { tableId: string; tableName: string; action: BaseAutomationAction }
);

const REFUSALS: Partial<Record<ChangeTaskResult["status"], FailureReason>> = {
  not_found: "not_editable",
  forbidden: "not_editable",
  invalid: "value_unavailable",
  incomplete: "missing_fields",
};
/** What is not foreseen counts as an error and is tried again. */
const refusal = (status: ChangeTaskResult["status"]): Error => {
  const reason = REFUSALS[status];
  return reason ? new Refused(reason) : new Error(`Unexpected: ${status}`);
};

const ENTRY_REFUSALS: Partial<
  Record<WriteBaseEntryResult["status"], FailureReason | BaseFailureReason>
> = {
  not_found: "not_editable",
  forbidden: "not_editable",
  invalid_value: "value_unavailable",
  locked: "base_locked",
  // Just now. The next attempt halts the rule.
  restricted: "not_editable",
};

/** Sets a field of an entry. True when that changed it. */
async function setInEntry(
  client: PoolClient,
  actor: Actor,
  baseId: string,
  tableId: string,
  entryId: string,
  { fieldId, value }: Extract<BaseAutomationAction, { type: "set_field" }>,
): Promise<boolean> {
  // Based on the version as it is, the change can only meet one that is made at the same time.
  const { rows } = await client.query<{ version: number }>(
    "SELECT version FROM base_entry WHERE id = $1",
    [entryId],
  );
  const version = rows[0]!.version;
  const written = await changeBaseEntry(actor, baseId, tableId, entryId, {
    version,
    values: { [fieldId]: value },
  });
  if (written.status === "changed") return written.entry.version !== version;
  const reason = ENTRY_REFUSALS[written.status];
  throw reason
    ? new Refused(reason)
    : new Error(`Unexpected: ${written.status}`);
}

/** Returns why there was nothing to do, null when there was. */
async function act(
  client: PoolClient,
  actor: Actor,
  runId: string,
  begun: Begun,
): Promise<string | null> {
  const { action, objectId } = begun;
  switch (action.type) {
    case "set_field": {
      if ("fieldId" in action) {
        const { placeId, tableId } = begun;
        return (await setInEntry(
          client,
          actor,
          placeId,
          tableId!,
          objectId,
          action,
        ))
          ? null
          : "unchanged";
      }
      // Finds the task only with the right to change it. The lock keeps its version until the end.
      const locked = await client.query<{ version: number }>(
        "SELECT version FROM task WHERE id = $1 FOR UPDATE",
        [objectId],
      );
      if (!locked.rows[0]) throw new Refused("not_editable");
      const { version } = locked.rows[0];
      const { field } = action;
      let { value } = action;
      // The rule names an entry of the list of its project, the task may have other lists.
      if ((field === "status" || field === "type") && value !== null) {
        value = await selectInTaskLists(
          client,
          objectId,
          field,
          value as string,
        );
        if (value === null) throw new Refused("value_unavailable");
      }
      const id = customFieldId(field);
      const changed = await changeTask(actor, objectId, {
        ...(id === null
          ? { [field]: value }
          : { customFields: { [id]: value } }),
        version,
      });
      if (changed.status !== "changed") throw refusal(changed.status);
      return changed.task.version === version ? "unchanged" : null;
    }
    case "create_task": {
      const created = await createTask(actor, action.projectId, {
        title: fillTitle(
          action.title,
          begun.tableId === null
            ? { Name: begun.title, Projekt: begun.placeName, Datum: begun.day }
            : {
                Name: begun.title.trim() || "Ohne Namen",
                Tabelle: begun.tableName,
                Base: begun.placeName,
                Datum: begun.day,
              },
        ),
      });
      if (created.status === "invalid") throw refusal(created.status);
      // The project went out of reach just now. The next attempt pauses the rule.
      if (created.status !== "created") {
        throw new Error(`Unexpected: ${created.status}`);
      }
      return null;
    }
    default: {
      const { rows } = await client.query<{
        reason: "no_recipient" | FailureReason | null;
      }>("SELECT app.tell_of_automation($1) AS reason", [runId]);
      const { reason } = rows[0]!;
      if (reason !== null && reason !== "no_recipient") {
        throw new Refused(reason);
      }
      return reason;
    }
  }
}

const carryOut = (actor: Actor, runId: string): Promise<void> =>
  withSharedTransaction(actor, async (client) => {
    const { rows } = await client.query<Begun>(
      `SELECT action, object_id AS "objectId", title, place_id AS "placeId", place_name AS "placeName",
              table_id AS "tableId", table_name AS "tableName", day
         FROM app.begin_automation_run($1)`,
      [runId],
    );
    if (!rows[0]) return;
    const nothing = await act(client, actor, runId, rows[0]);
    await client.query("SELECT app.finish_automation_run($1, $2)", [
      runId,
      nothing,
    ]);
  });

/** Carries out the run that is next. False when none is due. */
export async function carryOutNextRun(): Promise<boolean> {
  const { rows } = await query<{ run: string | null; account: string | null }>(
    "SELECT run, account FROM app.next_automation_run()",
  );
  if (!rows[0]) return false;
  const { run, account } = rows[0];
  // A rule was paused instead.
  if (run === null || account === null) return true;
  try {
    await carryOut(accountActor(account), run);
  } catch (error) {
    const reason = error instanceof Refused ? error.reason : null;
    if (reason === null) {
      log("error", "rule failed", { runId: run, ...errorFields(error) });
    }
    await query("SELECT app.fail_automation_run($1, $2)", [run, reason]);
  }
  return true;
}
