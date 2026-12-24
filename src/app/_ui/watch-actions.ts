"use server";

import { headers } from "next/headers";
import { getSessionActor } from "@/lib/auth/access";
import { getWatchState, setWatchState } from "@/lib/notifications";
import {
  WATCH_STATES,
  WATCHED_KINDS,
  type WatchedKind,
  type WatchState,
} from "@/lib/notifications/rules";

// The kind names a table.
const known = (kind: WatchedKind) => WATCHED_KINDS.includes(kind);
const sessionActor = async () => getSessionActor(await headers());

/** Null when it cannot be read. */
export async function getWatchAction(kind: WatchedKind, id: string) {
  const who = await sessionActor();
  return who && known(kind) ? getWatchState(who, kind, String(id)) : null;
}

export async function setWatchAction(
  kind: WatchedKind,
  id: string,
  state: WatchState,
) {
  const who = await sessionActor();
  if (!who || !known(kind) || !WATCH_STATES.includes(state)) return null;
  return setWatchState(who, kind, String(id), state);
}
