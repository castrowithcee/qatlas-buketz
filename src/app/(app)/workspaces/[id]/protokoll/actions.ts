"use server";

import { getTimeZone } from "@/lib/accounts/time-zone";
import { readLogState } from "@/app/_ui/log/address";
import { currentActor } from "../../../own-workspaces";
import { readContents, readLines } from "./data";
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
