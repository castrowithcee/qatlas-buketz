import type { Document } from "@hocuspocus/server";
import * as Y from "yjs";
import type { Actor } from "@/lib/auth/actor";
import type { Address } from "./documents";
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
   * Stores changes in the name of the actor and then hands them out. Throws when that fails. Which
   * ones is asked when it is their turn. Null when there are none by then. `connection` is the key of
   * the peer they come from.
   */
  abstract store(
    actor: Actor,
    connection: string,
    takeChanges: () => Uint8Array[],
  ): Promise<Status | null>;

  /** Reads what others stored since. False when the actor does not see it. */
  protected abstract readOn(actor: Actor): Promise<boolean>;

  /** Reads what others stored, with the rights of whoever has it open. */
  catchUp(revision = Infinity): Promise<void> {
    return this.inTurn(async () => {
      const connections = this.document.getConnections();
      const actors = new Map(
        connections.map(({ context }) => {
          const { actor } = (context as { peer: Peer }).peer.account!;
          return [actor.accountId, actor];
        }),
      );
      for (const actor of actors.values()) {
        if (this.revision >= revision) return;
        // Somebody else may still see it.
        if (await this.readOn(actor)) return;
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
