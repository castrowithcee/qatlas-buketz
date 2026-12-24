import type { Document } from "@hocuspocus/server";
import * as Y from "yjs";
import {
  readGuestBoardChanges,
  readLiveBoardChanges,
  storeGuestBoardChange,
  storeLiveBoardChange,
  type LiveBoardContent,
  type StoreGuestChangeResult,
  type StoreLiveBoardResult,
} from "@/lib/boards";
import { BoardCopy, loadBoard } from "@/lib/boards/format";
import type { BoardAddress, Reader } from "./documents";
import { OpenDocument } from "./open-document";

export type StoreBoardStatus = (
  StoreLiveBoardResult | StoreGuestChangeResult
)["status"];

/** A board that nobody changes for this long is not held twice. */
const COPY_REST_MS = 5 * 60_000;

/**
 * A board in the document of one generation. Once the board is in another one, this here is over:
 * Yjs would lose changes between the two without a word.
 */
export class OpenBoard extends OpenDocument<StoreBoardStatus> {
  readonly generation: number;
  /** Another document that holds the same, or null when it has to be made from the document again. */
  private copy: BoardCopy | null = null;
  private copiedAt = 0;

  /** Throws a BoardStateError when the content cannot be read. */
  constructor(
    document: Document,
    private readonly of: BoardAddress,
    { revision, generation, updates }: LiveBoardContent,
    onApplied: (after: number, upTo: number) => void,
    private readonly onRewritten: () => void,
  ) {
    super(document, of, revision, onApplied);
    this.generation = generation;
    loadBoard(document, updates);
  }

  store(
    reader: Reader,
    _connection: string,
    takeChanges: () => Uint8Array[],
  ): Promise<StoreBoardStatus | null> {
    return this.inTurn(async () => {
      const changes = takeChanges();
      if (changes.length === 0) return null;
      const { revision, generation } = this;
      const copy =
        this.copy ?? new BoardCopy([Y.encodeStateAsUpdate(this.document)]);
      // Only a stored change may stay in it, so it is given back after that.
      this.copy = null;
      const at = { revision, generation };
      const result =
        "guestSession" in reader
          ? await storeGuestBoardChange(reader.guestSession, copy, at, changes)
          : await storeLiveBoardChange(reader, this.of.id, copy, at, changes);
      if (result.status === "stored") {
        this.copy = copy;
        this.copiedAt = Date.now();
        this.handOut(result.revision, result.updates);
      } else if (result.status === "outdated_generation") this.onRewritten();
      return result.status;
    });
  }

  protected async readOn(reader: Reader): Promise<boolean> {
    const { revision, generation } = this;
    const at = { revision, generation };
    const since =
      "guestSession" in reader
        ? await readGuestBoardChanges(reader.guestSession, at)
        : await readLiveBoardChanges(reader, this.of.id, at);
    if (!since) return false;
    if (since.generation !== generation) {
      this.onRewritten();
      return true;
    }
    const isResting = Date.now() - this.copiedAt > COPY_REST_MS;
    const copy = isResting ? null : this.copy;
    this.copy = null;
    copy?.follow(since.updates);
    this.copy = copy;
    this.handOut(since.revision, since.updates);
    return true;
  }
}
