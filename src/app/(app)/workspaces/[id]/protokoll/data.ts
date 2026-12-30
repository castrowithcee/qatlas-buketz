import { getTimeZone } from "@/lib/accounts/time-zone";
import {
  auditContentCursorSchema,
  auditLineCursorSchema,
} from "@/lib/api/endpoints/protokoll";
import { decodeCursor, encodeCursor } from "@/lib/api/query";
import {
  getAuditLine,
  listAuditContents,
  listAuditLines,
  type AuditContentCursor,
  type AuditLine,
} from "@/lib/audit";
import { listMutableAuditAlerts } from "@/lib/audit/alerts";
import type { Actor } from "@/lib/auth/actor";
import type { LogState } from "@/app/_ui/log/address";
import type { LogPage } from "@/app/_ui/log/log";
import { auditFilter } from "./query";
import { contentView, toLogRow, type AuditRow, type ContentView } from "./rows";
import { trashStates, type TrashState } from "./trash";

export const LINES_PER_PAGE = 25;
export const CONTENTS_PER_PAGE = 20;
/** How far a line is searched for something to restore before "all" is offered without knowing. */
const SCAN_PAGE = 500;
const SCAN_PAGES = 10;

/** The cursor comes from the client. Undefined for one that is none. */
function cursorOf<S extends typeof auditLineCursorSchema>(
  after: string | null,
  schema: S,
) {
  try {
    return after === null ? null : decodeCursor(after, schema);
  } catch {
    return undefined;
  }
}

/** One page of the lines that the state asks for. Null when the actor may not read them. */
export async function readLines(
  actor: Actor,
  workspaceId: string,
  state: LogState,
  now: string,
  timeZone: string,
  after: string | null,
): Promise<LogPage<AuditRow> | null> {
  const cursor = cursorOf(after, auditLineCursorSchema);
  if (cursor === undefined) return null;
  const page = await listAuditLines(actor, workspaceId, {
    ...auditFilter(state, now, timeZone),
    limit: LINES_PER_PAGE,
    after: cursor,
  });
  if (page.status !== "ok") return null;
  return {
    items: await toRows(actor, workspaceId, page.items, timeZone),
    next: page.next && encodeCursor(page.next),
  };
}

/** With what the reader may mute. */
export async function toRows(
  actor: Actor,
  workspaceId: string,
  lines: AuditLine[],
  timeZone: string,
): Promise<AuditRow[]> {
  const mutable = await listMutableAuditAlerts(
    actor,
    workspaceId,
    lines.flatMap(({ actor, alert }) =>
      actor.type === "token" && alert ? [alert.id] : [],
    ),
  );
  return lines.map((line) => {
    const row = toLogRow(line, workspaceId, timeZone);
    return line.alert && mutable.has(line.alert.id)
      ? { ...row, mutable: true }
      : row;
  });
}

export type LineContent = ContentView & {
  id: string;
  /** Only of what a line deleted and the reader sees. */
  trash?: TrashState;
};

function contentCursor(after: string | null) {
  if (after === null) return null;
  try {
    return decodeCursor(after, auditContentCursorSchema);
  } catch {
    return undefined;
  }
}

/** One page of the contents of a line with what the trash holds of them. Null when it cannot be read. */
export async function readDeletions(
  actor: Actor,
  workspaceId: string,
  lineId: string,
  after: string | null,
) {
  const cursor = contentCursor(after);
  if (cursor === undefined) return null;
  const found = await getAuditLine(actor, workspaceId, lineId);
  if (found.status !== "ok") return null;
  const page = await listAuditContents(actor, workspaceId, lineId, {
    limit: CONTENTS_PER_PAGE,
    after: cursor,
  });
  if (page.status !== "ok") return null;
  const { action } = found.line;
  const deleted = action === "deleted";
  return {
    contents: page.items,
    states: deleted
      ? await trashStates(actor, workspaceId, page.items)
      : page.items.map(() => undefined),
    action,
    deleted,
    next: page.next && encodeCursor(page.next),
  };
}

/** Whether something of the whole line can be restored. */
async function hasRestorable(
  actor: Actor,
  workspaceId: string,
  lineId: string,
): Promise<boolean> {
  let after: AuditContentCursor | null = null;
  for (let pages = 0; pages < SCAN_PAGES; pages++) {
    const page = await listAuditContents(actor, workspaceId, lineId, {
      limit: SCAN_PAGE,
      after,
    });
    if (page.status !== "ok") return false;
    const states = await trashStates(actor, workspaceId, page.items);
    if (states.some((one) => one?.state === "open")) return true;
    if (!page.next) return false;
    after = page.next;
  }
  return true;
}

export async function readContents(
  actor: Actor,
  workspaceId: string,
  lineId: string,
  after: string | null,
): Promise<{
  items: LineContent[];
  next: string | null;
  /** Only with the first page of several: whether "all" can restore something. */
  restorable?: boolean;
} | null> {
  const page = await readDeletions(actor, workspaceId, lineId, after);
  if (!page) return null;
  const timeZone = await getTimeZone(actor);
  return {
    items: page.contents.map((content, index) => ({
      // A hidden content has no id of its own.
      id: `${after ?? ""} ${index}`,
      ...contentView(content, page.action, timeZone),
      trash: page.states[index],
    })),
    next: page.next,
    ...(after === null &&
      page.next &&
      page.deleted && {
        restorable: await hasRestorable(actor, workspaceId, lineId),
      }),
  };
}
