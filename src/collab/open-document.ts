import type { Document } from "@hocuspocus/server";
import * as Y from "yjs";
import type { Address, Reader } from "./documents";
import type { Peer } from "./peer";

/**
 * What somebody has open. Its document only ever holds what is stored: Hocuspocus sends every change
 * of the document to all connections at once, so a change gets there last.
 */
export abstract class OpenDocument<Status = unknown> {
  /** One after the other, because each builds on the revision the one before leaves behind. */
  private turn: Promise<unknown> = Promise.resolve();

  constructor(
    readonly document: Document,
    readonly address: Address,
    protected revision: number,
    /** Told which revisions were just handed out. */
    private readonly onApplied: (after: number, upTo: number) => void,
  ) {}

  /**
   * Stores changes in the name of the reader and then hands them out. Throws when that fails. Which
   * ones is asked when it is their turn. Null when there are none by then. `connection` is the key of
   * the peer they come from.
   */
  abstract store(
    reader: Reader,
    connection: string,
    takeChanges: () => Uint8Array[],
  ): Promise<Status | null>;

  /** Reads what others stored since. False when the reader does not see it. */
  protected abstract readOn(reader: Reader): Promise<boolean>;

  /** Reads what others stored, with the rights of whoever has it open. */
  catchUp(revision = Infinity): Promise<void> {
    return this.inTurn(async () => {
      const peers = this.document
        .getConnections()
        .map(({ context }) => (context as { peer: Peer }).peer)
        // Guests last: they share few connections to the database.
        .sort((a, b) => Number(!!a.guest) - Number(!!b.guest));
      const readers = new Map(peers.map(({ who, reader }) => [who, reader]));
      for (const reader of readers.values()) {
        if (this.revision >= revision) return;
        // Somebody else may still see it.
        if (await this.readOn(reader)) return;
      }
    });
  }

  /** Resolves when nothing is being stored any more. */
  async settled(): Promise<void> {
    await this.turn;
  }

  protected handOut(revision: number, updates: Uint8Array[]): void {
    const after = this.revision;
    // In one transaction Yjs drops what is gone again before anybody gets to see it.
    this.document.transact(
      () => {
        for (const update of updates) Y.applyUpdate(this.document, update);
      },
      { source: "local", skipStoreHooks: true },
    );
    this.revision = revision;
    if (revision > after) this.onApplied(after, revision);
  }

  protected inTurn<T>(work: () => Promise<T>): Promise<T> {
    const result = this.turn.then(work);
    this.turn = result.catch(() => {});
    return result;
  }
}
