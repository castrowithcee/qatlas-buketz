import { z } from "zod";
import { baseEntryParamsSchema } from "@/lib/api/endpoints/base-entries";
import { watchSchema } from "@/lib/api/endpoints/zusammenarbeit";
import { errors } from "@/lib/api/errors";
import { parseBody, parseInput } from "@/lib/api/input";
import type { ApiContext } from "@/lib/api/route";
import { seesBaseEntry } from "@/lib/bases";
import {
  getWatchState,
  setWatchState,
  type WatchedKind,
  type WatchState,
} from "@/lib/notifications";

/** The handlers for watching, shared by the routes of tasks, pages, projects and entries of bases. */

async function idOf(kind: WatchedKind, { auth, params }: ApiContext) {
  if (kind === "base_entry") {
    const ref = parseInput(baseEntryParamsSchema, params, "parameter");
    if (!(await seesBaseEntry(auth.actor, ref))) throw errors.notFound();
    return ref.entryId;
  }
  const name = `${kind}Id`;
  return parseInput(z.object({ [name]: z.uuid() }), params, "parameter")[name]!;
}

function answer(state: WatchState | null) {
  if (state === null) throw errors.notFound();
  return Response.json({ state });
}

export function getWatchHandler(kind: WatchedKind) {
  return async (context: ApiContext) =>
    answer(
      await getWatchState(context.auth.actor, kind, await idOf(kind, context)),
    );
}

export function putWatchHandler(kind: WatchedKind) {
  return async (context: ApiContext) => {
    const id = await idOf(kind, context);
    const { state } = await parseBody(watchSchema, context.request);
    return answer(await setWatchState(context.auth.actor, kind, id, state));
  };
}
