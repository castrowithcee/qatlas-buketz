import { headers } from "next/headers";
import { listAccountEvents, listAccounts } from "@/lib/accounts/administration";
import { listOpenInvitations } from "@/lib/invitations";
import { errorFields, log } from "@/lib/log";
import { listAllWorkspaces } from "@/lib/workspaces";

const WAIT_MS = 2_000;
/** Names of locked accounts shown, the rest is counted. */
const LOCKED_NAMES = 3;
const LATEST_EVENTS = 3;

/** Null instead of a failure or a long wait, so that the state of the services still shows. */
async function inTime<T>(list: Promise<T>): Promise<T | null> {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), WAIT_MS);
  });
  const read = list.catch((error) => {
    log("error", "list of the instance not read", errorFields(error));
    return null;
  });
  const result = await Promise.race([read, late]);
  clearTimeout(timer);
  return result;
}

/** The lists of the start page beside the overview. Each operation checks who asks. */
export async function readStartLists() {
  const request = await headers();
  const [workspaces, locked, invitations, events] = await Promise.all([
    inTime(listAllWorkspaces(request)),
    inTime(
      listAccounts(request, {
        status: "locked",
        limit: LOCKED_NAMES,
        after: null,
      }),
    ),
    inTime(listOpenInvitations(request)),
    inTime(listAccountEvents(request, { limit: LATEST_EVENTS, before: null })),
  ]);
  return {
    workspaces: workspaces?.status === "ok" ? workspaces.workspaces : null,
    lockedNames:
      locked?.status === "ok" ? locked.items.map(({ name }) => name) : null,
    invitations,
    events: events?.status === "ok" ? events.items : null,
  };
}

export type StartLists = Awaited<ReturnType<typeof readStartLists>>;
