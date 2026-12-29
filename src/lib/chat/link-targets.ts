import type { Actor } from "@/lib/auth/actor";
import type { Color, StatusMark } from "@/lib/catalogs/rules";
import { withActingAccount } from "@/lib/db";
import { selectTitles } from "@/lib/pages/content-titles";
import type { PageSymbol } from "@/lib/symbols/rules";
import { selectShortIds } from "@/lib/tasks/short-id";
import type { ChatLinkKind } from "./rules";
import { mayExist } from "./shared";

type Target = { kind: ChatLinkKind; id: string };

/** What the actor may know of something that a message names. */
export type ChatLinkTarget = Target &
  (
    | {
        access: true;
        /** Of a page it may be empty. */
        title: string;
        /** Its address in the interface. */
        href: string;
        /** Of a page, board or task: where it is. */
        place: string | null;
        symbol: PageSymbol | null;
        /** Of a task alone, like the status. */
        shortId: string | null;
        status: { name: string; color: Color; mark: StatusMark } | null;
        /** Of a board: the address of its picture as it is now. */
        picture: string | null;
      }
    /** Hidden, in the trash, gone, in another workspace or never there. Nothing tells which. */
    | { access: false }
  );

/**
 * These targets as the actor sees them now, in the order given. A message does not change with what
 * it names, so whoever shows it asks again when a change in the workspace names a target or the
 * access of the actor. Null without the workspace.
 */
export function readChatLinkTargets(
  actor: Actor,
  workspaceId: string,
  targets: Target[],
): Promise<ChatLinkTarget[] | null> {
  if (!mayExist(actor, workspaceId, ...targets.map(({ id }) => id))) {
    return Promise.resolve(null);
  }
  return withActingAccount(actor, async (client) => {
    const { rows } = await client.query<{ allowed: boolean }>(
      "SELECT app.is_workspace_member($1) AS allowed",
      [workspaceId],
    );
    if (!rows[0]!.allowed) return null;
    const own = `/workspaces/${workspaceId.toLowerCase()}/`;
    const keyOf = ({ kind, id }: { kind: string; id: string }) =>
      `${kind} ${id.toLowerCase()}`;
    // The workspace is no place, so a file opens among those of the whole workspace.
    const titles = await selectTitles(client, workspaceId, targets);
    const seen = new Map(
      titles
        .filter(({ title, href }) => title !== null && href?.startsWith(own))
        .map((it) => [keyOf(it), it]),
    );
    const shortIds = await selectShortIds(
      client,
      targets.flatMap((it) =>
        it.kind === "task" && seen.has(keyOf(it)) ? [it.id] : [],
      ),
    );
    return targets.map(({ kind, id }) => {
      const found = seen.get(keyOf({ kind, id }));
      if (!found) return { kind, id, access: false };
      const { status, statusColor, statusMark } = found;
      return {
        kind,
        id,
        access: true,
        title: found.title!,
        href: found.href!,
        place: found.place ?? null,
        symbol: found.symbol ?? null,
        shortId: shortIds.get(id.toLowerCase()) ?? null,
        status:
          status && statusColor && statusMark
            ? { name: status, color: statusColor, mark: statusMark }
            : null,
        picture: found.picture ?? null,
      };
    });
  });
}
