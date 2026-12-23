import type { Document } from "@hocuspocus/server";
import * as Y from "yjs";
import type { Actor } from "@/lib/auth/actor";
import {
  readLiveChanges,
  storeLiveChange,
  type StoreLiveResult,
} from "@/lib/pages";
import { PageCopy } from "@/lib/pages/collab/copy";
import { FORMAT_VERSION } from "@/lib/pages/format/types";
import type { Peer } from "./peer";

/**
 * A page that somebody has open. Its document only ever holds what is stored: Hocuspocus sends
 * every change of the document to all connections at once, so a change gets there last.
 */
export class OpenPage {
  /** Another document that holds the same, or null when it has to be made again. */
  private copy: PageCopy | null = null;
  /** One after the other, because each builds on the revision the one before leaves behind. */
  private turn: Promise<unknown> = Promise.resolve();

  constructor(
    readonly document: Document,
    private revision: number,
    /** Told which revisions were just handed out. */
    private readonly onApplied: (after: number, upTo: number) => void,
  ) {}

  /**
   * Stores changes in the name of the actor and then hands them out. Throws when that fails. Which
   * ones is asked when it is their turn. Null when there are none by then.
   */
  store(
    actor: Actor,
    takeChanges: () => Uint8Array[],
  ): Promise<StoreLiveResult["status"] | null> {
    return this.inTurn(async () => {
      const changes = takeChanges();
      if (changes.length === 0) return null;
      const copy =
        this.copy ??
        new PageCopy(Y.encodeStateAsUpdate(this.document), FORMAT_VERSION);
      // Only a stored change may stay in it.
      this.copy = null;
      const result = await storeLiveChange(
        actor,
        this.document.name,
        copy,
        this.revision,
        changes,
      );
      if (result.status === "stored") {
        this.copy = copy;
        this.handOut(result.revision, result.updates);
      }
      return result.status;
    });
  }

  /** Reads what others stored, with the rights of whoever has the page open. */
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
        const since = await readLiveChanges(
          actor,
          this.document.name,
          this.revision,
        );
        // Somebody else may still see the page.
        if (!since) continue;
        const { copy } = this;
        this.copy = null;
        copy?.follow(since.updates);
        this.handOut(since.current, since.updates);
        this.copy = copy;
        return;
      }
    });
  }

  /** Resolves when nothing is being stored any more. */
  async settled(): Promise<void> {
    await this.turn;
  }

  private handOut(revision: number, updates: Uint8Array[]) {
    // In one transaction Yjs drops text that is gone again before anybody gets to see it.
    this.document.transact(
      () => {
        for (const update of updates) Y.applyUpdate(this.document, update);
      },
      { source: "local", skipStoreHooks: true },
    );
    const after = this.revision;
    this.revision = revision;
    if (revision > after) this.onApplied(after, revision);
  }

  private inTurn<T>(work: () => Promise<T>): Promise<T> {
    const result = this.turn.then(work);
    this.turn = result.catch(() => {});
    return result;
  }
}
