import type { Actor } from "@/lib/auth/actor";
import { withActingAccount } from "@/lib/db";
import type { ButtonRunReason } from "./base-rules";
import { isId, type AutomationRunStatus } from "./rules";

/**
 * Pressing a button of an entry. Needs project.edit in the base, a token may too. The press only queues a run
 * of the rule of the button, which the worker carries out for the account of the rule like any other.
 */

export type ButtonRef = {
  baseId: string;
  tableId: string;
  entryId: string;
  fieldId: string;
};

export type PressResult =
  | { status: "pressed"; run: { id: string; status: AutomationRunStatus } }
  /** unavailable: no rule, or one that is off, rests or cannot act, without saying which. */
  | { status: "not_found" | "forbidden" | "unavailable" }
  /** The base is protected against the actor. */
  | { status: "locked" | "restricted" };

const idsOf = ({ baseId, tableId, entryId, fieldId }: ButtonRef) => [
  baseId,
  tableId,
  entryId,
  fieldId,
];

export async function pressButton(
  actor: Actor,
  button: ButtonRef,
): Promise<PressResult> {
  if (!idsOf(button).every(isId)) return { status: "not_found" };
  return withActingAccount(actor, async (client) => {
    const { rows } = await client.query<{
      outcome: PressResult["status"];
      run: string;
      status: AutomationRunStatus;
    }>(
      "SELECT outcome, run, status FROM app.press_base_button($1, $2, $3, $4)",
      idsOf(button),
    );
    const { outcome, run, status } = rows[0]!;
    return outcome === "pressed"
      ? { status: outcome, run: { id: run, status } }
      : { status: outcome };
  });
}

export type ButtonRun = {
  id: string;
  status: AutomationRunStatus;
  reason: ButtonRunReason | null;
};

/** A run that a press of the actor was answered with, null for every other. */
export async function getButtonRun(
  actor: Actor,
  button: ButtonRef,
  runId: string,
): Promise<ButtonRun | null> {
  if (![...idsOf(button), runId].every(isId)) return null;
  return withActingAccount(actor, async (client) => {
    const { rows } = await client.query<Omit<ButtonRun, "id">>(
      "SELECT status, reason FROM app.base_button_run($1, $2, $3, $4, $5)",
      [...idsOf(button), runId],
    );
    return rows[0] ? { id: runId.toLowerCase(), ...rows[0] } : null;
  });
}
