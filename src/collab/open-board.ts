import type { Document } from "@hocuspocus/server";
import * as Y from "yjs";
import {
  readGuestBoardChanges,
  type readGuestClients,
  readLiveBoardChanges,
  storeGuestBoardChange,
  storeLiveBoardChange,
  type LiveBoardContent,
  type StoreGuestChangeResult,
  type StoreLiveBoardResult,
} from "@/lib/boards";
import { BoardCopy, loadBoard } from "@/lib/boards/format";
import { GUEST_LIMITS } from "@/lib/boards/guest-rules";
import type { BoardAddress, Reader } from "./documents";
import { OpenDocument } from "./open-document";

export type StoreBoardStatus = (
  StoreLiveBoardResult | StoreGuestChangeResult
)["status"];

/** The one who had a client ID is not known any more. */
const SOMEBODY = "";

/** A board that nobody changes for this long is not held twice. */
const COPY_REST_MS = 5 * 60_000;

const rest = (ms: number) =>
  ms > 0 ? new Promise((done) => setTimeout(done, ms)) : undefined;

/**
 * A board in the document of one generation. Once the board is in another one, this here is over:
 * Yjs would lose changes between the two without a word.
 */
export class OpenBoard extends OpenDocument<StoreBoardStatus> {
  readonly generation: number;
  /** Another document that holds the same, or null when it has to be made from the document again. */
  private copy: BoardCopy | null = null;
  private copiedAt = 0;
  /** Who was the first under each client ID of Yjs. Whoever drew under one of another would replace what that one draws. */
  private readonly owners: Map<number, string>;
  /** Until then no change of a guest gets a turn. */
  private guestsRestUntil = 0;

  /** Throws a BoardStateError when the content cannot be read. */
  constructor(
    document: Document,
    private readonly of: BoardAddress,
    { revision, generation, updates }: LiveBoardContent,
    onApplied: (after: number, upTo: number) => void,
    private readonly onRewritten: () => void,
    guestClients: Awaited<ReturnType<typeof readGuestClients>> = [],
  ) {
    super(document, of, revision, onApplied);
    this.generation = generation;
    loadBoard(document, updates);
    this.owners = new Map(
      guestClients.map(({ client, guestId }) => [client, guestId ?? SOMEBODY]),
    );
  }

  /** Whether the client ID belongs to somebody else. */
  isOfAnother(client: number, person: string): boolean {
    return (this.owners.get(client) ?? person) !== person;
  }

  /** Gives the client ID to the first who asks for it. False for one that this person may not have. */
  take(client: number, person: string, isGuest: boolean): boolean {
    const owner = this.owners.get(client);
    if (owner !== undefined) return owner === person;
    if (isGuest) {
      // Of a member who is not here right now.
      if (Y.getState(this.document.store, client) > 0) return false;
      const own = [...this.owners.values()].filter((it) => it === person);
      if (own.length >= GUEST_LIMITS.clientIds) return false;
    }
    this.owners.set(client, person);
    return true;
  }

  async store(
    reader: Reader,
    _connection: string,
    takeChanges: () => Uint8Array[],
  ): Promise<StoreBoardStatus | null> {
    const isGuest = "guestSession" in reader;
    if (isGuest) await rest(this.guestsRestUntil - Date.now());
    return this.inTurn(async () => {
      // Another guest was faster.
      if (isGuest && this.guestsRestUntil > Date.now()) return null;
      const changes = takeChanges();
      if (changes.length === 0) return null;
      const { revision, generation } = this;
      const since = Date.now();
      const copy =
        this.copy ?? new BoardCopy([Y.encodeStateAsUpdate(this.document)]);
      // Only a stored change may stay in it, so it is given back after that.
      this.copy = null;
      let busyMs = Date.now() - since;
      copy.begin();
      const at = { revision, generation };
      const result = isGuest
        ? await storeGuestBoardChange(
            reader.guestSession,
            copy,
            at,
            changes,
            (client) => this.take(client, reader.guestId, true),
          )
        : await storeLiveBoardChange(reader, this.of.id, copy, at, changes);
      if (result.status === "stored" || copy.isIntact) this.copy = copy;
      if (result.status === "stored") {
        this.copiedAt = Date.now();
        const storedAt = Date.now();
        this.handOut(result.revision, result.updates);
        busyMs += Date.now() - storedAt;
      } else if (result.status === "outdated_generation") this.onRewritten();
      if (isGuest) {
        busyMs += copy.busyMs;
        this.guestsRestUntil = since + busyMs / GUEST_LIMITS.busyShare;
      }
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
