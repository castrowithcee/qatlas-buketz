import type { Actor } from "@/lib/auth/actor";
import type { ButtonRun } from "@/lib/automations/buttons";
import { UUID } from "@/lib/bases/shared";
import { withActingAccount } from "@/lib/db";
import { isAppPlace, type AppPlace } from "./entries";

/**
 * Pressing a button of an app, for an entry that its page shows the actor. The access to edit in the app is enough, the
 * rule acts for its own account, see app.press_app_button.
 */

export type AppButtonPlace = AppPlace & { blockId: string };

export type PressAppButtonResult =
  | { status: "pressed"; run: Pick<ButtonRun, "id" | "status"> }
  /** forbidden: the account only reads in this app. unavailable: the rule is off, rests or cannot act, without saying which. */
  | { status: "not_found" | "forbidden" | "unavailable" };

const isButton = (place: AppButtonPlace, entryId: string) =>
  isAppPlace(place) && UUID.test(entryId);

export async function pressAppButton(
  actor: Actor,
  place: AppButtonPlace,
  entryId: string,
): Promise<PressAppButtonResult> {
  if (!isButton(place, entryId)) return { status: "not_found" };
  return withActingAccount(actor, async (client) => {
    const { rows } = await client.query<{
      outcome: PressAppButtonResult["status"];
      run: string;
      status: ButtonRun["status"];
    }>(
      "SELECT outcome, run, status FROM app.press_app_button($1, $2, $3, $4)",
      [place.appId, place.pageId, place.blockId, entryId],
    );
    const { outcome, run, status } = rows[0]!;
    return outcome === "pressed"
      ? { status: outcome, run: { id: run, status } }
      : { status: outcome };
  });
}

/** What became of a press of the actor, null for every other run and once the page does not show the entry any more. */
export async function getAppButtonRun(
  actor: Actor,
  place: AppButtonPlace,
  entryId: string,
  runId: string,
): Promise<ButtonRun | null> {
  if (!isButton(place, entryId) || !UUID.test(runId)) return null;
  return withActingAccount(actor, async (client) => {
    const { rows } = await client.query<Omit<ButtonRun, "id">>(
      "SELECT status, reason FROM app.app_button_run($1, $2, $3, $4, $5)",
      [place.appId, place.pageId, place.blockId, entryId, runId],
    );
    return rows[0] ? { id: runId.toLowerCase(), ...rows[0] } : null;
  });
}
