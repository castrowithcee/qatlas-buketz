import {
  auditContentCursorSchema,
  auditLineCursorSchema,
} from "@/lib/api/endpoints/protokoll";
import { decodeCursor, encodeCursor } from "@/lib/api/query";
import { listAuditContents, listAuditLines } from "@/lib/audit";
import type { Actor } from "@/lib/auth/actor";
import type { LogState } from "@/app/_ui/log/address";
import type { LogPage } from "@/app/_ui/log/log";
import { auditFilter } from "./query";
import { contentView, toLogRow, type AuditRow, type ContentView } from "./rows";

export const LINES_PER_PAGE = 25;
export const CONTENTS_PER_PAGE = 20;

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
    items: page.items.map((line) => toLogRow(line, workspaceId)),
    next: page.next && encodeCursor(page.next),
  };
}

export async function readContents(
  actor: Actor,
  workspaceId: string,
  lineId: string,
  after: string | null,
): Promise<{
  items: (ContentView & { id: string })[];
  next: string | null;
} | null> {
  let cursor = null;
  if (after !== null) {
    try {
      cursor = decodeCursor(after, auditContentCursorSchema);
    } catch {
      return null;
    }
  }
  const page = await listAuditContents(actor, workspaceId, lineId, {
    limit: CONTENTS_PER_PAGE,
    after: cursor,
  });
  if (page.status !== "ok") return null;
  return {
    items: page.items.map((content, index) => ({
      // A hidden content has no id of its own.
      id: `${after ?? ""} ${index}`,
      ...contentView(content),
    })),
    next: page.next && encodeCursor(page.next),
  };
}
