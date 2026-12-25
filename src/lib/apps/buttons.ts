import type { Actor } from "@/lib/auth/actor";
import type { ButtonRun } from "@/lib/automations/buttons";
import { UUID } from "@/lib/bases/shared";
import { withActingAccount } from "@/lib/db";
import { isAppPlace, type AppPlace } from "./entries";

/**
 * Pressing a button of an app. The access to edit in the app is enough, the rule acts for its own account, see
 * app.press_app_button. On a page of kind list it takes the entry, one that the page shows the actor. On one of kind free
 * the button has its own, which is never told: `entryId` is null there.
 */

export type AppButtonPlace = AppPlace & { blockId: string };

export type PressAppButtonResult =
  | { status: "pressed"; run: Pick<ButtonRun, "id" | "status"> }
  /** forbidden: the account only reads in this app. unavailable: the rule is off, rests or cannot act, without saying which. */
  | { status: "not_found" | "forbidden" | "unavailable" };

const isButton = (place: AppButtonPlace, entryId: string | null) =>
  isAppPlace(place) && (entryId === null || UUID.test(entryId));

export async function pressAppButton(
  actor: Actor,
  place: AppButtonPlace,
  entryId: string | null,
): Promise<PressAppButtonResult> {
  if (!isButton(place, entryId)) return { status: "not_found" };
  return withActingAccount(actor, async (client) => {
    const { rows } = await client.query<{
      outcome: PressAppButtonResult["status"];
      run: string;
      status: ButtonRun["status"];
    }>(
      entryId === null
        ? "SELECT outcome, run, status FROM app.press_app_page_button($1, $2, $3)"
        : "SELECT outcome, run, status FROM app.press_app_button($1, $2, $3, $4)",
      [place.appId, place.pageId, place.blockId, ...(entryId ? [entryId] : [])],
    );
    const { outcome, run, status } = rows[0]!;
    return outcome === "pressed"
      ? { status: outcome, run: { id: run, status } }
      : { status: outcome };
  });
}

/** What became of a press of the actor, null for every other run and once the page does not show the button or the entry any more. */
export async function getAppButtonRun(
  actor: Actor,
  place: AppButtonPlace,
  entryId: string | null,
  runId: string,
): Promise<ButtonRun | null> {
  if (!isButton(place, entryId) || !UUID.test(runId)) return null;
  return withActingAccount(actor, async (client) => {
    const { rows } = await client.query<Omit<ButtonRun, "id">>(
      entryId === null
        ? "SELECT status, reason FROM app.app_page_button_run($1, $2, $3, $4)"
        : "SELECT status, reason FROM app.app_button_run($1, $2, $3, $5, $4)",
      [
        ...[place.appId, place.pageId, place.blockId, runId],
        ...(entryId ? [entryId] : []),
      ],
    );
    return rows[0] ? { id: runId.toLowerCase(), ...rows[0] } : null;
  });
}
