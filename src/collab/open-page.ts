import type { Document } from "@hocuspocus/server";
import * as Y from "yjs";
import type { Actor } from "@/lib/auth/actor";
import type { StoreLiveResult } from "@/lib/pages";
import { PageCopy } from "@/lib/pages/collab/copy";
import { FORMAT_VERSION } from "@/lib/pages/format/types";
import { DOCUMENTS, type PageAddress } from "./documents";
import { OpenDocument } from "./open-document";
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
 * A page or description. What is stored of a description holds more than anybody may get. That stays
 * in the copy, and the document only gets what `since` gives out.
 */
export class OpenPage extends OpenDocument<StoreLiveResult["status"]> {
  /**
   * Another document that holds the same, or null when it has to be made again: that of a page from
   * the document, that of a description from what is stored.
   */
  private copy: PageCopy | null = null;
  private readonly takenOff = new TakenOff();

  constructor(
    document: Document,
    private readonly of: PageAddress,
    { revision, updates }: Content,
    onApplied: (after: number, upTo: number) => void,
  ) {
    super(document, of, revision, onApplied);
    if (of.kind === "task") this.copy = copyOfDescription(updates);
    const visible = this.copy ? [this.copy.since()] : updates;
    document.transact(() => {
      for (const update of visible) Y.applyUpdate(document, update);
    });
  }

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
      const { kind, id } = this.of;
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
    return this.inTurn(this.of.kind === "task" ? () => whenFree(work) : work);
  }

  protected async readOn(actor: Actor): Promise<boolean> {
    const { kind, id } = this.of;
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
    const { copy, revision, of } = this;
    this.copy = null;
    if (copy) return { copy, revision };
    if (of.kind === "page") {
      const state = Y.encodeStateAsUpdate(this.document);
      return { copy: new PageCopy(state, FORMAT_VERSION), revision };
    }
    const content = await DOCUMENTS.task.read(actor, of.id);
    return (
      content && {
        copy: copyOfDescription(content.updates),
        revision: content.revision,
      }
    );
  }

  protected override handOut(revision: number, updates: Uint8Array[]) {
    this.takenOff.forgetNamedIn(updates);
    if (this.of.kind === "task") {
      if (revision === this.revision) return;
      updates = [this.copy!.since(Y.encodeStateVector(this.document))];
    }
    super.handOut(revision, updates);
  }
}
