import type { Actor } from "@/lib/auth/actor";
import { getWorkspaceExportHead } from "@/lib/workspaces";
import { workspaceArchive } from "./archive";
import { heldDelivery, type HeldDelivery } from "./held-delivery";
import { blocks, jsonText } from "./json";
import { safeBaseName } from "./names";
import {
  WORKSPACE_EXPORT_FORMAT,
  WORKSPACE_EXPORT_FORMAT_VERSION,
} from "./workspace-format";
import {
  exportedSymbol,
  workspaceLists,
  type ListedBoard,
} from "./workspace-lists";

export type WorkspaceExport = HeldDelivery;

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
  return heldDelivery(
    actor,
    workspaceId,
    { authenticated, signal, archive: withFiles },
    async () => {
      const head = await getWorkspaceExportHead(actor, workspaceId);
      if (!head) return null;
      const symbol = await exportedSymbol(actor, workspaceId);
      return { ...head, workspace: { ...head.workspace, symbol } };
    },
    (head, { demand, check, documentDone, signal }) => {
      // Few bytes each: an archive may name many files.
      const files: { id: string; version: number }[] = [];
      const boards: ListedBoard[] = [];
      const enterPlaces = (ids: string[]) => demand({ "project.view": ids });
      const document = {
        format: WORKSPACE_EXPORT_FORMAT,
        formatVersion: WORKSPACE_EXPORT_FORMAT_VERSION,
        ...head,
        ...workspaceLists({
          actor,
          workspaceId,
          enterPlaces,
          onFile: withFiles
            ? (id, version) => files.push({ id, version })
            : undefined,
          onBoard: withFiles ? (board) => boards.push(board) : undefined,
        }),
      };
      const text = blocks(jsonText(document));
      const name = safeBaseName(head.workspace.name, "Workspace");
      return {
        fileName: `${name}-Export.${withFiles ? "zip" : "json"}`,
        source: withFiles
          ? workspaceArchive(text, {
              actor,
              files,
              boards,
              enterPlaces,
              documentDone,
              check,
              signal,
            })
          : text,
      };
    },
  );
}
