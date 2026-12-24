import type { PoolClient } from "pg";
import type { Actor } from "@/lib/auth/actor";
import { readAuthEnv } from "@/lib/auth/config";
import type {
  FileHolders,
  FileOptions,
  PreparedFiles,
  ReadPage,
} from "@/lib/pages/move-files";
import { selectRevision, type StoredBoard } from "./content-sql";
import { prepareWrite, storeWithin, type PreparedWrite } from "./content-write";
import { namedBy } from "./derive";
import { BoardDocument, BoardStateError, fileOf } from "./format";

/**
 * How boards take their files along to another place, by the rules in src/lib/pages/move-files.ts.
 * Only what an image shows goes along. A link to a file keeps leading to it wherever the two are.
 */

type Change = PreparedWrite<never>;
export type BoardFiles = PreparedFiles<Change>;
/** How a caller wants the files to be treated. */
export type BoardFileOptions = Pick<
  FileOptions<Change>,
  "copyLeft" | "prepared"
>;

function shownAt(
  page: string,
  { current, updates }: Pick<StoredBoard, "current" | "updates">,
): ReadPage {
  const elements = BoardDocument.load(updates).all();
  const named = namedBy(elements, readAuthEnv().publicUrl).filter(
    ({ kind }) => kind === "image" || kind === "file",
  );
  const shown = named.filter(({ kind }) => kind === "image");
  return {
    page,
    revision: current,
    blocks: [...new Set(named.map(({ element }) => element))],
    files: [...new Set(shown.map(({ id }) => id))],
  };
}

/** The result, or undefined for a board whose content cannot be read. */
async function unlessDamaged<T>(work: Promise<T>): Promise<T | undefined> {
  try {
    return await work;
  } catch (error) {
    if (error instanceof BoardStateError) return undefined;
    throw error;
  }
}

async function selectShown(
  client: PoolClient,
  board: string,
): Promise<ReadPage | null> {
  const stored = await selectRevision(client, board);
  return stored && shownAt(board, stored);
}

/** `from`: where the boards are before they move. */
export const boardHolders = (
  actor: Actor,
  from?: "trash",
): FileHolders<Change> => ({
  async read(within, board) {
    const shown = await unlessDamaged(
      within((client) => selectShown(client, board)),
    );
    if (shown !== undefined) return shown;
    // Then its files stay where they are.
    const { rows } = await within((client) =>
      client.query<{ revision: number }>(
        "SELECT revision FROM board_head WHERE board_id = $1",
        [board],
      ),
    );
    return rows[0] ? { page: board, blocks: [], files: [], ...rows[0] } : null;
  },
  async relink(within, board, files) {
    const copyOf = new Map(files);
    let read: ReadPage;
    const prepared = await unlessDamaged(
      prepareWrite<never>(
        actor,
        board,
        {
          from,
          checksFiles: true,
          make: (found) => {
            read = shownAt(board, found.board);
            return {
              status: "made",
              patches: found.current.all().flatMap((element) => {
                const copy = copyOf.get(fileOf(element)?.toLowerCase() ?? "");
                if (!copy) return [];
                const data = element.customData as Record<string, unknown>;
                const set = { customData: { ...data, file: copy } };
                return [{ id: element.id, set }];
              }),
            };
          },
        },
        within,
      ),
    );
    if (prepared?.status === "not_found") return null;
    if (prepared?.status !== "prepared") return "refused";
    return { read: read!, change: prepared.change && prepared };
  },
  async store(client, _, board, change) {
    const { status } = await storeWithin(client, actor, board, change);
    return status === "stored";
  },
});
