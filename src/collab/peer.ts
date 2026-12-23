import {
  MessageType,
  OutgoingMessage,
  type WebSocketLike,
} from "@hocuspocus/server";
import type { Actor } from "@/lib/auth/actor";
import { COLLAB_CLOSE, type CollabClose } from "@/lib/pages/collab-protocol";

/** How long a browser may take to answer that the connection ends. */
const CLOSE_MS = 2_000;

type Socket = WebSocketLike & {
  /** The one of the library ws, which takes the limit for the largest message from there. */
  _receiver?: { _maxPayload: number };
};

/** How much of what a browser sent may wait here. */
export type QueueLimit = { messages: number; bytes: number };

/** A message that is not done yet. */
export type Waiting = {
  message: Uint8Array;
  /** Of the page, when it holds one. */
  change: Uint8Array | null;
  /** Together with one before it. */
  isStored: boolean;
  /** It was not possible together with others. */
  isAlone: boolean;
};

/** Changes stored together. One change may be larger. */
const BUNDLE_CHANGES = 200;
const BUNDLE_BYTES = 200_000;

/** A browser that has a page open, or asks for that. To Hocuspocus it is the socket. */
export class Peer implements WebSocketLike {
  /** Nothing goes in or out any more. */
  isEnded = false;
  /** Whether it has sent what it signs in with. */
  hasAsked = false;
  /** Known once it is let in, like the next two. */
  account?: { actor: Actor; sessionId: string };
  /** Of the page. Known after the first answer of AccessWatch. */
  workspaceId?: string;
  canEdit = false;
  /** Changes that build on something this browser has not sent yet, without a confirmation. */
  readonly incomplete: Uint8Array[] = [];

  /** In the order they came, which is the one Hocuspocus handles them in. */
  private readonly queue: Waiting[] = [];
  private queuedBytes = 0;
  private held: { messages: Uint8Array[]; end: () => void } | null = null;
  /** Resolves when nothing is held. */
  private released: Promise<void> = Promise.resolve();

  constructor(
    readonly pageId: string,
    private readonly socket: Socket,
    private readonly terminate: () => void,
    private readonly onEnd: () => void,
  ) {}

  get readyState(): number {
    return this.socket.readyState;
  }

  /** Only Hocuspocus and this class send, and nothing but bytes. */
  send(message: Uint8Array): void {
    if (this.isEnded) return;
    if (this.held) this.held.messages.push(message);
    else this.socket.send(message);
  }

  /** Hocuspocus gave up on it, for reasons that are none of the browser. */
  close(): void {
    this.end(COLLAB_CLOSE.later);
  }

  end({ code, reason }: CollabClose): void {
    if (this.isEnded) return;
    this.isEnded = true;
    this.held?.end();
    this.held = null;
    this.socket.close(code, reason);
    setTimeout(this.terminate, CLOSE_MS).unref();
    this.onEnd();
  }

  /** Without a word, for who has not signed in. The browser comes back as after any lost connection. */
  drop(): void {
    this.isEnded = true;
    this.terminate();
  }

  limitMessage(bytes: number): void {
    const { _receiver: receiver } = this.socket;
    if (!receiver) throw new Error("The size of messages cannot be limited");
    receiver._maxPayload = bytes;
  }

  /** Keeps a message until it is done. False when there is no place left. */
  take(
    message: Uint8Array,
    change: Uint8Array | null,
    limit: QueueLimit,
  ): boolean {
    this.queue.push({ message, change, isStored: false, isAlone: false });
    this.queuedBytes += message.byteLength;
    return (
      this.queue.length <= limit.messages && this.queuedBytes <= limit.bytes
    );
  }

  /** The first message is done. */
  done(): void {
    this.queuedBytes -= this.queue.shift()?.message.byteLength ?? 0;
  }

  /** Whether the change that is handled now was stored together with an earlier one. */
  get isStored(): boolean {
    return this.queue[0]!.isStored;
  }

  /**
   * The change that is handled now and what waits behind it, to be stored together: nothing waits
   * unless storing takes longer than writing. Empty as long as it is not known that this browser
   * may still change the page.
   */
  bundle(): Waiting[] {
    if (this.isEnded || this.held || !this.canEdit) return [];
    const first = this.queue[0]!;
    const parts = [first];
    let bytes = first.change!.length;
    for (const next of first.isAlone ? [] : this.queue.slice(1)) {
      if (!next.change) continue;
      bytes += next.change.length;
      if (parts.length === BUNDLE_CHANGES || bytes > BUNDLE_BYTES) break;
      parts.push(next);
    }
    return parts;
  }

  /**
   * Nothing gets out and no message is handled until it is known what this browser still may do.
   * What waits needs no limit: without an answer of the database there is nothing new to send
   * either, and after 30 seconds the connection ends.
   */
  hold(): void {
    if (this.isEnded || this.held) return;
    const { promise, resolve } = Promise.withResolvers<void>();
    this.held = { messages: [], end: resolve };
    this.released = promise;
  }

  release(): void {
    const { held } = this;
    this.held = null;
    held?.messages.forEach((message) => this.send(message));
    held?.end();
  }

  /** Whether a message of this browser may be handled, as soon as that is known. */
  async mayGoOn(): Promise<boolean> {
    await this.released;
    return !this.isEnded;
  }

  /** The browser gets told like after its sign-in, so its provider knows the new scope. */
  setCanEdit(canEdit: boolean): void {
    if (this.canEdit === canEdit) return;
    this.canEdit = canEdit;
    this.incomplete.length = 0;
    this.send(
      new OutgoingMessage(this.pageId)
        .writeAuthenticated(!canEdit)
        .toUint8Array(),
    );
  }

  /** The provider counts only messages it sees as a sign of life, not the pings of a WebSocket. */
  ping(): void {
    this.send(Uint8Array.of(MessageType.Ping));
  }
}
