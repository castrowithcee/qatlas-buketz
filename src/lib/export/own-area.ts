import type { Actor } from "@/lib/auth/actor";
import { listChatsForExport } from "@/lib/chat";
import { outsideSnapshot, type SnapshotLimit } from "@/lib/db/snapshot";
import { getOwnAreaForExport, type OwnPlace } from "@/lib/personal/export";
import { readAllHeldPermissions } from "@/lib/permissions";
import { listTaskReferencesForExport } from "@/lib/tasks";
import { archiveEntries, collectFiles } from "./archive";
import { baseFiles, type ListedBase } from "./base";
import { collectChats } from "./chats";
import {
  heldDelivery,
  type HeldContext,
  type HeldDelivery,
} from "./held-delivery";
import { allPages, blocks, gathered, jsonText } from "./json";
import { safeBaseName, uniqueNames } from "./names";
import { exportPageArchive } from "./page-archive";
import { exportTasks } from "./tasks";
import {
  WORKSPACE_EXPORT_FORMAT,
  WORKSPACE_EXPORT_FORMAT_VERSION,
} from "./workspace-format";
import {
  exportedSymbol,
  ownAreaLists,
  type ListedBoard,
} from "./workspace-lists";
import { zip, type ZipEntry } from "./zip";

const REFERENCES_PAGE = 1000;

/**
 * The personal area of the actor with its projects and bases as a ZIP: the document of the export of a
 * workspace about these places alone, with the contents of their files, the tasks of each project as
 * CSV, each base in the open format for one and as CSV files and the pages of each place as an archive of their own, all
 * of which the imports of Qatlas One read. With it come the own conversations in the workspace.
 *
 * Document, tasks and bases are one state of the database. Each archive of pages is another one, because
 * the first is given up before the files, which can take hours. Rights are looked up as for the
 * export of a workspace. limit: held until the end.
 */
export function exportOwnArea(
  actor: Actor,
  workspaceId: string,
  {
    authenticated,
    limit,
  }: { authenticated: () => Promise<boolean>; limit: SnapshotLimit },
): Promise<HeldDelivery> {
  return heldDelivery(
    actor,
    workspaceId,
    {
      authenticated,
      archive: true,
      limits: [limit],
      readHeld: async () => ({
        ...(await readAllHeldPermissions(actor, workspaceId)),
        chats: (await listChatsForExport(actor, workspaceId, "own")).map(
          ({ id }) => id,
        ),
      }),
    },
    async () => {
      const area = await getOwnAreaForExport(actor, workspaceId);
      if (!area) return null;
      const own = area.places.find(({ kind }) => kind === "personal")!;
      return {
        places: area.places,
        document: {
          ...area.head,
          workspace: {
            ...area.head.workspace,
            symbol: await exportedSymbol(actor, workspaceId),
          },
          // Of what the export is about nothing is hidden.
          notIncluded: {
            ...{ projects: 0, teamspaces: 0, bases: 0, chatChannels: 0 },
            // A token gets nothing of the chat, whatever its level.
            directMessages: actor.tokenId !== undefined,
          },
          personalArea: {
            id: own.id,
            symbol: await exportedSymbol(actor, own.id),
          },
        },
      };
    },
    ({ places, document }, context) => ({
      fileName: "export.zip",
      source: gathered(
        zip(
          entries(actor, workspaceId, places, document, authenticated, context),
        ),
      ),
    }),
  );
}

async function* entries(
  actor: Actor,
  workspaceId: string,
  places: OwnPlace[],
  head: object,
  authenticated: () => Promise<boolean>,
  { demand, check, documentDone, signal }: HeldContext,
): AsyncGenerator<ZipEntry> {
  const enterPlaces = (ids: string[]) => demand({ "project.view": ids });
  const enterChats = (chats: string[]) => demand({ chats });

  const ofTheTeam = new Set<string>();
  for await (const { id } of allPages((after: string | null) =>
    listTaskReferencesForExport(actor, workspaceId, {
      limit: REFERENCES_PAGE,
      after,
    }),
  )) {
    ofTheTeam.add(id);
  }
  const csvName = uniqueNames();
  for (const { kind, id, name } of places) {
    if (kind !== "project") continue;
    await enterPlaces([id]);
    const tasks = await exportTasks(actor, id, ";", ofTheTeam);
    if (!tasks) throw new Error("A listed project cannot be read");
    yield {
      name: `tasks/${csvName(safeBaseName(name, "Projekt"), ".csv")}`,
      content: bytes(tasks.chunks),
    };
  }

  // Few bytes each.
  const { files, onFile } = collectFiles();
  const bases: ListedBase[] = [];
  yield* baseFiles(
    places.flatMap(({ kind, id }) => (kind === "base" ? id : [])),
    { actor, scope: "own", enterPlaces, onFile },
    bases,
  );

  const boards: ListedBoard[] = [];
  const { chats, onChat } = collectChats();
  const document = {
    format: WORKSPACE_EXPORT_FORMAT,
    formatVersion: WORKSPACE_EXPORT_FORMAT_VERSION,
    ...head,
    bases,
    ...ownAreaLists({
      actor,
      workspaceId,
      enterPlaces,
      enterChats,
      onFile,
      onBoard: (board) => boards.push(board),
      onChat,
    }),
  };
  yield* archiveEntries(blocks(jsonText(document)), {
    actor,
    files,
    boards,
    chats,
    scope: "own",
    enterPlaces,
    enterChats,
    documentDone,
    check,
    signal,
  });

  const zipName = uniqueNames();
  for (const { kind, id, name, hasPages } of places) {
    if (kind === "base" || !hasPages) continue;
    const pages = await outsideSnapshot(() =>
      exportPageArchive(
        actor,
        { kind, placeId: id },
        { authenticated, signal, limits: [], readHeld: readAllHeldPermissions },
      ),
    );
    // Deleted since the document was written: the next try is without it.
    if (pages.status !== "ok") throw new Error("A listed place is gone");
    yield {
      name: `pages/${zipName(safeBaseName(name, "Seiten"), ".zip")}`,
      stored: true,
      content: pages.chunks,
    };
  }
}

async function* bytes(chunks: AsyncIterable<string | Buffer>) {
  for await (const chunk of chunks) yield Buffer.from(chunk);
}
