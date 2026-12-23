import type { Actor } from "@/lib/auth/actor";
import {
  openSnapshot,
  outsideSnapshot,
  type SnapshotLimit,
} from "@/lib/db/snapshot";
import {
  readHeldPermissions,
  stillHolds,
  type HeldPermissions,
} from "@/lib/permissions";
import { getWorkspaceExportHead } from "@/lib/workspaces";
import { deliver, ExportEnded, type Delivery } from "./delivery";
import { blocks, jsonText } from "./json";
import { safeBaseName } from "./names";
import {
  WORKSPACE_EXPORT_FORMAT,
  WORKSPACE_EXPORT_FORMAT_VERSION,
} from "./workspace-format";
import { workspaceLists } from "./workspace-lists";

/** Exports of workspaces at a time, over all processes. Each one holds a snapshot open. */
const PLACES = 3;
/** Between two looks at the rights while the download runs. */
const CHECK_MS = 1_000;

export type WorkspaceExport =
  | { status: "ok"; fileName: string; chunks: Delivery }
  /** own: another export of the account is running, otherwise too many of others. */
  | { status: "busy"; own: boolean }
  | { status: "not_found" };

/**
 * Everything the actor may read in a workspace as one JSON document, read from one state of the
 * database while it is downloaded. The rights are looked up outside that state again and again, and
 * the download breaks off as soon as one of them has ended. authenticated tells whether the
 * credentials of the caller still count. Whoever does not read the chunks to their end returns them.
 */
export async function exportWorkspace(
  actor: Actor,
  workspaceId: string,
  {
    authenticated,
    signal,
  }: { authenticated: () => Promise<boolean>; signal?: AbortSignal },
): Promise<WorkspaceExport> {
  if (!(await stillHolds(actor, workspaceId, {}))) {
    return { status: "not_found" };
  }
  const own: SnapshotLimit = {
    key: `export:account:${actor.accountId}`,
    places: 1,
  };
  const opened = await openSnapshot(actor, [
    own,
    { key: "export", places: PLACES },
  ]);
  if (opened.status === "busy") {
    return { status: "busy", own: opened.key === own.key };
  }
  const { run, close } = opened.snapshot;
  try {
    const start = await run(async () => {
      const head = await getWorkspaceExportHead(actor, workspaceId);
      return (
        head && { head, held: await readHeldPermissions(actor, workspaceId) }
      );
    });
    if (!start) {
      await close();
      return { status: "not_found" };
    }
    const { head, held } = start;

    const demand = (rights: HeldPermissions) =>
      outsideSnapshot(async () => {
        if (
          !(await authenticated()) ||
          !(await stillHolds(actor, workspaceId, rights))
        ) {
          throw new ExportEnded("access_lost");
        }
      });
    let checkedAt = -Infinity;
    const check = async () => {
      const now = performance.now();
      if (now - checkedAt < CHECK_MS) return;
      await demand(held);
      checkedAt = now;
    };
    const document = {
      format: WORKSPACE_EXPORT_FORMAT,
      formatVersion: WORKSPACE_EXPORT_FORMAT_VERSION,
      ...head,
      ...workspaceLists({
        actor,
        workspaceId,
        enterPlaces: (ids) => demand({ "project.view": ids }),
      }),
    };
    return {
      status: "ok",
      fileName: `${safeBaseName(head.workspace.name, "Workspace")}-Export.json`,
      chunks: deliver(blocks(jsonText(document)), {
        run,
        check,
        free: close,
        signal,
      }),
    };
  } catch (error) {
    await close();
    throw error;
  }
}
