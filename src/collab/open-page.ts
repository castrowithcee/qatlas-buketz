import type { Document } from "@hocuspocus/server";
import * as Y from "yjs";
import type { Actor } from "@/lib/auth/actor";
import type { StoreLiveResult } from "@/lib/pages";
import { PageCopy } from "@/lib/pages/collab/copy";
import { FORMAT_VERSION } from "@/lib/pages/format/types";
import { DOCUMENTS, type Address } from "./documents";
import type { Peer } from "./peer";
import { TakenOff } from "./taken-off";

type Content = { revision: number; updates: Uint8Array[] };

const copyOfDescription = (updates: Uint8Array[]) =>
  new PageCopy(Y.mergeUpdates(updates), FORMAT_VERSION, "text");

/**
 * Descriptions stored at once. Each keeps a connection to the database until its text is written
 * out, from about 30 ms to a second for the longest, and pages need connections as well.
 */
const DESCRIPTIONS_AT_ONCE = 2;
let storing = 0;
const waiting: (() => void)[] = [];

async function whenFree<T>(work: () => Promise<T>): Promise<T> {
  if (storing < DESCRIPTIONS_AT_ONCE) storing++;
  else await new Promise<void>((resolve) => waiting.push(resolve));
  try {
    return await work();
  } finally {
    const next = waiting.shift();
    if (next) next();
    else storing--;
  }
}

/**
 * A page or description that somebody has open. Its document only ever holds what is stored:
 * Hocuspocus sends every change of the document to all connections at once, so a change gets there
 * last.
 *
 * What is stored of a description holds more than anybody may get. That stays in the copy, and the
 * document only gets what `since` gives out.
 */
export class OpenPage {
  /**
   * Another document that holds the same, or null when it has to be made again: that of a page from
   * the document, that of a description from what is stored.
   */
  private copy: PageCopy | null = null;
  private revision: number;
  private readonly takenOff = new TakenOff();
  /** One after the other, because each builds on the revision the one before leaves behind. */
  private turn: Promise<unknown> = Promise.resolve();

  constructor(
    readonly document: Document,
    readonly address: Address,
    { revision, updates }: Content,
    /** Told which revisions were just handed out. */
    private readonly onApplied: (after: number, upTo: number) => void,
  ) {
    this.revision = revision;
    if (address.kind === "task") this.copy = copyOfDescription(updates);
    const visible = this.copy ? [this.copy.since()] : updates;
    document.transact(() => {
      for (const update of visible) Y.applyUpdate(document, update);
    });
  }

  /**
   * Stores changes in the name of the actor and then hands them out. Throws when that fails. Which
   * ones is asked when it is their turn. Null when there are none by then. `connection` is the key of
   * the peer they come from.
   */
  store(
    actor: Actor,
    connection: string,
    takeChanges: () => Uint8Array[],
  ): Promise<StoreLiveResult["status"] | null> {
    const work = async () => {
      const changes = takeChanges();
      if (changes.length === 0) return null;
      const taken = await this.takeCopy(actor);
      if (!taken) return "not_found";
      const { copy, revision } = taken;
      const { kind, id } = this.address;
      const result = await DOCUMENTS[kind].store(
        actor,
        id,
        copy,
        revision,
        changes,
        this.takenOff.by(connection),
      );
      if (result.status === "stored") {
        this.copy = copy;
        this.handOut(result.revision, result.updates);
        this.takenOff.add(connection, result.takenOff ?? []);
      }
      return result.status;
    };
    return this.inTurn(
      this.address.kind === "task" ? () => whenFree(work) : work,
    );
  }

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

  /** False when the actor does not see it. */
  private async readOn(actor: Actor): Promise<boolean> {
    const { kind, id } = this.address;
    if (kind === "task" && !this.copy) {
      const taken = await this.takeCopy(actor);
      if (!taken) return false;
      this.copy = taken.copy;
      this.handOut(taken.revision, []);
      return true;
    }
    const since = await DOCUMENTS[kind].readChanges(actor, id, this.revision);
    if (!since) return false;
    const { copy } = this;
    this.copy = null;
    copy?.follow(since.updates);
    this.copy = copy;
    this.handOut(since.current, since.updates);
    return true;
  }

  /**
   * The copy and the revision it holds. Only a stored change may stay in it, so it is given back
   * after that.
   */
  private async takeCopy(
    actor: Actor,
  ): Promise<{ copy: PageCopy; revision: number } | null> {
    const { copy, revision, address } = this;
    this.copy = null;
    if (copy) return { copy, revision };
    if (address.kind === "page") {
      const state = Y.encodeStateAsUpdate(this.document);
      return { copy: new PageCopy(state, FORMAT_VERSION), revision };
    }
    const content = await DOCUMENTS.task.read(actor, address.id);
    return (
      content && {
        copy: copyOfDescription(content.updates),
        revision: content.revision,
      }
    );
  }

  private handOut(revision: number, updates: Uint8Array[]) {
    const after = this.revision;
    this.takenOff.forgetNamedIn(updates);
    if (this.address.kind === "task") {
      if (revision === after) return;
      updates = [this.copy!.since(Y.encodeStateVector(this.document))];
    }
    // In one transaction Yjs drops text that is gone again before anybody gets to see it.
    this.document.transact(
      () => {
        for (const update of updates) Y.applyUpdate(this.document, update);
      },
      { source: "local", skipStoreHooks: true },
    );
    this.revision = revision;
    if (revision > after) this.onApplied(after, revision);
  }

  private inTurn<T>(work: () => Promise<T>): Promise<T> {
    const result = this.turn.then(work);
    this.turn = result.catch(() => {});
    return result;
  }
}
