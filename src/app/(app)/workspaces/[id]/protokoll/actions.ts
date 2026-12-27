"use server";

import { getTimeZone } from "@/lib/accounts/time-zone";
import { readLogState } from "@/app/_ui/log/address";
import { currentActor } from "../../../own-workspaces";
import { restoreAction } from "@/app/(app)/papierkorb/actions";
import { restorationOf } from "@/app/_ui/search/restoration";
import { restoreBaseApp } from "@/lib/apps";
import type { Actor } from "@/lib/auth/actor";
import { refresh } from "next/cache";
import { readContents, readDeletions, readLines } from "./data";
import { RESULT_TEXTS, type RestoreOutcome } from "./results";
import { trashStates, type TrashState } from "./trash";
import { LOG_FILTERS, UUID } from "./query";

// The arguments come from the client. What the account may read is checked by the operations.

/** The lines after `after` for the same search. */
export async function loadOlderLines(
  workspaceId: string,
  query: string,
  now: string,
  after: string,
) {
  const actor = await currentActor();
  if (!actor || !UUID.test(workspaceId) || Number.isNaN(Date.parse(now))) {
    return null;
  }
  const search = new URLSearchParams(query);
  const state = readLogState(
    Object.fromEntries(
      [...search.keys()].map((key) => [key, search.getAll(key)]),
    ),
    LOG_FILTERS,
  );
  return readLines(
    actor,
    workspaceId,
    state,
    new Date(now).toISOString(),
    await getTimeZone(actor),
    after,
  );
}

export async function loadContents(
  workspaceId: string,
  lineId: string,
  after: string | null,
) {
  const actor = await currentActor();
  if (!actor || !UUID.test(workspaceId) || !UUID.test(lineId)) return null;
  return readContents(actor, workspaceId, lineId, after);
}

type Open = Extract<TrashState, { state: "open" }>;

async function restoreOnce(
  actor: Actor,
  { hit }: Open,
): Promise<{ done: true } | { done: false; message: string }> {
  if (hit.kind === "base_app") {
    const result = await restoreBaseApp(
      actor,
      hit.place!.id,
      hit.id,
      hit.deletion!.version,
    );
    if (result.status !== "restored") {
      return { done: false, message: "Die App ließ sich nicht zurückholen." };
    }
    refresh();
    return { done: true };
  }
  const answer = await restoreAction(restorationOf(hit));
  if (answer.status === "restored") return { done: true };
  return {
    done: false,
    message:
      answer.status === "refused"
        ? answer.message
        : "Das braucht eine Bestätigung. Stelle es einzeln wieder her.",
  };
}

/**
 * Restores what of one page of the contents of a line is still in the trash, or only the one at `only`. What and as
 * which version comes from the line and the trash, never from the client. The outcomes are by the place in the page;
 * one that was not open when the page was read is left out.
 */
export async function restoreContents(
  workspaceId: string,
  lineId: string,
  after: string | null,
  only?: number,
): Promise<{ index: number; outcome: RestoreOutcome }[] | null> {
  const actor = await currentActor();
  if (!actor || !UUID.test(workspaceId) || !UUID.test(lineId)) return null;
  const page = await readDeletions(actor, workspaceId, lineId, after);
  if (!page) return null;
  const outcomes: { index: number; outcome: RestoreOutcome }[] = [];
  // One after the other: each may bring others along.
  for (const [index, state] of page.states.entries()) {
    if (state?.state !== "open" || (only !== undefined && only !== index)) {
      continue;
    }
    let open = state;
    let outcome: RestoreOutcome | undefined;
    for (let attempt = 0; !outcome; attempt++) {
      const result = await restoreOnce(actor, open);
      if (result.done) {
        outcome = { restored: true, text: RESULT_TEXTS.restored };
        break;
      }
      const [now] = await trashStates(actor, workspaceId, [
        page.contents[index]!,
      ]);
      // Somebody, or one restored before it, brought it back meanwhile.
      if (now?.state === "missing") {
        outcome = { restored: true, text: RESULT_TEXTS.restored };
      } else if (
        attempt === 0 &&
        now?.state === "open" &&
        now.hit.deletion!.version !== open.hit.deletion!.version
      ) {
        open = now;
      } else {
        outcome = { restored: false, text: result.message };
      }
    }
    outcomes.push({ index, outcome });
  }
  return outcomes;
}
