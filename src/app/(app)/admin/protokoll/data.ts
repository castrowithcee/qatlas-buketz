import { headers } from "next/headers";
import { listAccountEvents } from "@/lib/accounts/administration";
import { getTimeZone } from "@/lib/accounts/time-zone";
import { accountActor } from "@/lib/auth/actor";
import { requireInstanceAdmin } from "@/lib/auth/page";
import { readLogState, type LogParams } from "@/app/_ui/log/address";
import { LOG_FILTERS, logInput } from "./query";

const EVENTS_PER_PAGE = 50;

/** One page of the log as the address asks for it, for who is signed in. */
export async function readLog(
  params: LogParams,
  before: string | null,
  now: string,
) {
  const session = await requireInstanceAdmin();
  const state = readLogState(params, LOG_FILTERS);
  const timeZone = await getTimeZone(accountActor(session.user.id));
  const page = await listAccountEvents(await headers(), {
    limit: EVENTS_PER_PAGE,
    before,
    ...logInput(state, now, timeZone),
  });
  return { state, page };
}
