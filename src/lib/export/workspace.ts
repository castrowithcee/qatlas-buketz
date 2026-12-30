import type { Actor } from "@/lib/auth/actor";
import { withActingAccount } from "@/lib/db";
import { listChatsForExport } from "@/lib/chat";
import { hideOtherPrivatePlaces } from "@/lib/inspection/access";
import { readHeldPermissions } from "@/lib/permissions";
import { getWorkspaceExportHead } from "@/lib/workspaces";
import { archiveEntries, collectFiles } from "./archive";
import {
  baseDocuments,
  baseFiles,
  type BaseExportContext,
  type ListedBase,
} from "./base";
import { collectChats } from "./chats";
import {
  heldDelivery,
  type HeldContext,
  type HeldDelivery,
} from "./held-delivery";
import { blocks, gathered, jsonText, StreamedList } from "./json";
import { safeBaseName } from "./names";
import {
  WORKSPACE_EXPORT_FORMAT,
  WORKSPACE_EXPORT_FORMAT_VERSION,
} from "./workspace-format";
import {
  baseIds,
  exportedSymbol,
  workspaceLists,
  type ListedBoard,
} from "./workspace-lists";
import { zip, type ZipEntry } from "./zip";

export type WorkspaceExport = HeldDelivery;

/**
 * Everything the actor may read in a workspace as one JSON document, read from one state of the
 * database while it is downloaded. The rights are looked up outside that state again and again, and
 * the download breaks off as soon as one of them has ended. authenticated tells whether the
 * credentials of the caller still count. Whoever does not read the chunks to their end returns them.
 *
 * withFiles makes it an archive with the bases as files of their own and the contents of the files. Those are
 * read after the document, when that state is given up already together with its place. The archive
 * keeps one of its own and that of the account until the end.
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
    {
      ...{ authenticated, signal, archive: withFiles },
      readHeld: async () => ({
        ...(await readHeldPermissions(actor, workspaceId)),
        chats: (await listChatsForExport(actor, workspaceId)).map(
          ({ id }) => id,
        ),
      }),
    },
    async () => {
      const head = await getWorkspaceExportHead(actor, workspaceId);
      if (!head) return null;
      const symbol = await exportedSymbol(actor, workspaceId);
      return { ...head, workspace: { ...head.workspace, symbol } };
    },
    (head, context) => {
      const name = safeBaseName(head.workspace.name, "Workspace");
      return withFiles
        ? {
            fileName: `${name}-Export.zip`,
            source: gathered(zip(entries(actor, workspaceId, head, context))),
          }
        : {
            fileName: `${name}-Export.json`,
            source: blocks(
              jsonText(jsonDocument(actor, workspaceId, head, context)),
            ),
          };
    },
  );
}

const FORMAT = {
  format: WORKSPACE_EXPORT_FORMAT,
  formatVersion: WORKSPACE_EXPORT_FORMAT_VERSION,
};

function jsonDocument(
  actor: Actor,
  workspaceId: string,
  head: object,
  { demand }: HeldContext,
) {
  const enterPlaces = (ids: string[]) => demand({ "project.view": ids });
  const enterChats = (chats: string[]) => demand({ chats });
  const context = { actor, workspaceId, enterPlaces, enterChats };
  return {
    ...FORMAT,
    ...head,
    bases: new StreamedList(ofTheTeam(context, baseDocuments)),
    ...workspaceLists(context),
  };
}

async function* entries(
  actor: Actor,
  workspaceId: string,
  head: object,
  { demand, check, documentDone, signal }: HeldContext,
): AsyncGenerator<ZipEntry> {
  const enterPlaces = (ids: string[]) => demand({ "project.view": ids });
  // Few bytes each: an archive may name many files.
  const { files, onFile } = collectFiles();
  const enterChats = (chats: string[]) => demand({ chats });
  const context = { actor, workspaceId, enterPlaces, enterChats, onFile };
  const bases: ListedBase[] = [];
  yield* ofTheTeam(context, (ids, base) => baseFiles(ids, base, bases));
  const boards: ListedBoard[] = [];
  const { chats, onChat } = collectChats();
  const document = {
    ...FORMAT,
    ...head,
    bases,
    ...workspaceLists({
      ...{ ...context, onChat },
      onBoard: (board) => boards.push(board),
    }),
  };
  yield* archiveEntries(blocks(jsonText(document)), {
    ...{ actor, files, boards, chats, enterPlaces, enterChats },
    ...{ documentDone, check, signal },
  });
}

/**
 * What read makes of the bases of the team. Meanwhile everything in personal areas is hidden, also what the actor
 * sees there, because the export does not have it: entries lead there like to anything that is hidden.
 */
async function* ofTheTeam<T>(
  context: BaseExportContext & { workspaceId: string },
  read: (
    ids: AsyncIterable<string>,
    context: BaseExportContext,
  ) => AsyncIterable<T>,
): AsyncGenerator<T> {
  const { actor, workspaceId } = context;
  // For the rest of the snapshot, which is one transaction. The id of no personal place hides all of them.
  const hide = (except: string) =>
    withActingAccount(actor, (client) =>
      hideOtherPrivatePlaces(client, except),
    );
  await hide(workspaceId);
  yield* read(baseIds(context), context);
  await hide("");
}
