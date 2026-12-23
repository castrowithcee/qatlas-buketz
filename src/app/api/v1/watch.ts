import { z } from "zod";
import { watchSchema } from "@/lib/api/endpoints/zusammenarbeit";
import { errors } from "@/lib/api/errors";
import { parseBody, parseInput } from "@/lib/api/input";
import type { ApiContext } from "@/lib/api/route";
import {
  getWatchState,
  setWatchState,
  type WatchedKind,
  type WatchState,
} from "@/lib/notifications";

/** The handlers for watching, shared by the routes of tasks, pages and projects. */

const idOf = (kind: WatchedKind, params: ApiContext["params"]) =>
  parseInput(z.object({ [`${kind}Id`]: z.uuid() }), params, "parameter")[
    `${kind}Id`
  ]!;

function answer(state: WatchState | null) {
  if (state === null) throw errors.notFound();
  return Response.json({ state });
}

export function getWatchHandler(kind: WatchedKind) {
  return async ({ auth, params }: ApiContext) =>
    answer(await getWatchState(auth.actor, kind, idOf(kind, params)));
}

export function putWatchHandler(kind: WatchedKind) {
  return async ({ request, auth, params }: ApiContext) => {
    const id = idOf(kind, params);
    const { state } = await parseBody(watchSchema, request);
    return answer(await setWatchState(auth.actor, kind, id, state));
  };
}
