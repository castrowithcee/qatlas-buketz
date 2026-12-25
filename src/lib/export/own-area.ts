import type { Actor } from "@/lib/auth/actor";
import { outsideSnapshot, type SnapshotLimit } from "@/lib/db/snapshot";
import { getOwnAreaForExport, type OwnPlace } from "@/lib/personal/export";
import { readAllHeldPermissions } from "@/lib/permissions";
import { listTaskReferencesForExport } from "@/lib/tasks";
import { archiveEntries } from "./archive";
import { readBaseDocument } from "./base";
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
 * CSV, each base in the open format for one and the pages of each place as an archive of their own, all
 * of which the imports of Buketz read.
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
      readHeld: readAllHeldPermissions,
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
          notIncluded: { projects: 0, teamspaces: 0, bases: 0 },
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
  head: { asOf: Date },
  authenticated: () => Promise<boolean>,
  { demand, check, documentDone, signal }: HeldContext,
): AsyncGenerator<ZipEntry> {
  const enterPlaces = (ids: string[]) => demand({ "project.view": ids });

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

  const jsonName = uniqueNames();
  const bases: { id: string; name: string; path: string }[] = [];
  for (const { kind, id, name } of places) {
    if (kind !== "base") continue;
    await enterPlaces([id]);
    const base = await readBaseDocument(actor, id, head.asOf);
    if (!base) throw new Error("A listed base cannot be read");
    const path = `bases/${jsonName(safeBaseName(name, "Base"), ".json")}`;
    bases.push({ id, name, path });
    yield { name: path, content: blocks(jsonText(base)) };
  }

  // Few bytes each.
  const files: { id: string; version: number }[] = [];
  const boards: ListedBoard[] = [];
  const document = {
    format: WORKSPACE_EXPORT_FORMAT,
    formatVersion: WORKSPACE_EXPORT_FORMAT_VERSION,
    ...head,
    bases,
    ...ownAreaLists({
      actor,
      workspaceId,
      enterPlaces,
      onFile: (id, version) => files.push({ id, version }),
      onBoard: (board) => boards.push(board),
    }),
  };
  yield* archiveEntries(blocks(jsonText(document)), {
    actor,
    files,
    boards,
    scope: "own",
    enterPlaces,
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
