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
import { workspaceArchive } from "./archive";
import { deliver, ExportEnded, type Delivery } from "./delivery";
import { blocks, jsonText } from "./json";
import { safeBaseName } from "./names";
import {
  WORKSPACE_EXPORT_FORMAT,
  WORKSPACE_EXPORT_FORMAT_VERSION,
} from "./workspace-format";
import { workspaceLists } from "./workspace-lists";

/** Exports that hold a snapshot open at a time, over all processes. */
const SNAPSHOTS: SnapshotLimit = { key: "export", places: 3 };
/** Archives at a time, until their last file. They take hours, so they must not hold up the others. */
const ARCHIVES: SnapshotLimit = { key: "archive", places: 3 };
/** Between two looks at the rights while the download runs. */
const CHECK_MS = 1_000;
/** How long the files of an archive may take: enough for some hundred gigabytes. */
const FILES_MS = 12 * 60 * 60_000;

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
 *
 * withFiles makes it an archive with the contents of the files. They are read after the document,
 * when that state is given up already together with its place. The archive keeps one of its own and
 * that of the account until the end.
 */
export async function exportWorkspace(
  actor: Actor,
  workspaceId: string,
  {
    authenticated,
    signal,
    withFiles = false,
  }: {
    authenticated: () => Promise<boolean>;
    signal?: AbortSignal;
    withFiles?: boolean;
  },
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
    SNAPSHOTS,
    ...(withFiles ? [ARCHIVES] : []),
  ]);
  if (opened.status === "busy") {
    return { status: "busy", own: opened.key === own.key };
  }
  const { run, leave, keep, close } = opened.snapshot;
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
    let left = false;
    let checkedAt = -Infinity;
    const check = async () => {
      const now = performance.now();
      if (now - checkedAt < CHECK_MS) return;
      await demand(held);
      if (left) await keep();
      checkedAt = now;
    };
    // Few bytes each: an archive may name many files.
    const files: { id: string; version: number }[] = [];
    const document = {
      format: WORKSPACE_EXPORT_FORMAT,
      formatVersion: WORKSPACE_EXPORT_FORMAT_VERSION,
      ...head,
      ...workspaceLists({
        actor,
        workspaceId,
        enterPlaces: (ids) => demand({ "project.view": ids }),
        onFile: withFiles
          ? (id, version) => files.push({ id, version })
          : undefined,
      }),
    };
    const text = blocks(jsonText(document));
    const ended = new AbortController();
    const chunks: Delivery = deliver(
      withFiles
        ? workspaceArchive(text, {
            actor,
            files,
            documentDone: async () => {
              await leave([SNAPSHOTS.key]);
              left = true;
              chunks.allow(FILES_MS);
            },
            check,
            signal: ended.signal,
          })
        : text,
      {
        run,
        check,
        free: () => {
          ended.abort();
          return close();
        },
        signal,
      },
    );
    const name = safeBaseName(head.workspace.name, "Workspace");
    return {
      status: "ok",
      fileName: `${name}-Export.${withFiles ? "zip" : "json"}`,
      chunks,
    };
  } catch (error) {
    await close();
    throw error;
  }
}
