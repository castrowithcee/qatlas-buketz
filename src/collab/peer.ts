import {
  MessageType,
  OutgoingMessage,
  type WebSocketLike,
} from "@hocuspocus/server";
import type { Actor } from "@/lib/auth/actor";
import {
  COLLAB_CLOSE,
  COLLAB_PRESENCE_PER_SECOND,
  type CollabClose,
  type CollabProtection,
} from "@/lib/pages/collab-protocol";
import type { Address, OpenConnection, Reader } from "./documents";
import type { Guest } from "./guests";

/** How long a browser may take to answer that the connection ends. */
const CLOSE_MS = 2_000;

type Socket = WebSocketLike & {
  /** The one of the library ws, which takes the limit for the largest message from there. */
  _receiver?: { _maxPayload: number };
  /** What was sent and has not left yet. */
  bufferedAmount?: number;
};

/** How much of what a browser sent may wait here. */
export type QueueLimit = { messages: number; bytes: number };

/** A message that is not done yet. */
export type Waiting = {
  message: Uint8Array;
  /** Of the document, when it holds one. */
  change: Uint8Array | null;
  /** Together with one before it. */
  isStored: boolean;
  /** It was not possible together with others. */
  isAlone: boolean;
};

/** Changes stored together. One change may be larger. */
const BUNDLE_CHANGES = 200;
const BUNDLE_BYTES = 200_000;

/**
 * A browser that has a page, description or board open, or asks for that. To Hocuspocus it is the
 * socket.
 */
export class Peer implements WebSocketLike {
  /** Nothing goes in or out any more. */
  isEnded = false;
  /** Whether it has sent what it signs in with. */
  hasAsked = false;
  /** One of the two is known once it is let in, like the next two. */
  account?: { actor: Actor; sessionId: string; name: string };
  guest?: Guest;
  /** Of what it has open. Known after the first answer of AccessWatch. */
  workspaceId?: string;
  canEdit = false;
  /** Only for a board: which document the browser has, or null for an empty one. */
  generation: number | null = null;
  /** Whether it was told which document it gets. */
  hasGeneration = false;
  /** Only of a page, as the browser knows it. */
  protection: CollabProtection = "none";
  /** Like canEdit. Who may not see the history gets no names. */
  canSeeHistory = false;
  /** What others get to know of it, set when it is let in. */
  key = "";
  color = "";
  /** The one client ID under which it may say where its cursor is. */
  clientId?: number;
  /** Whether it was sent names, and whether it has missed one since. */
  hasNames = false;
  hasStaleNames = false;
  private presence = { since: 0, count: 0 };
  private expiry: NodeJS.Timeout | undefined;
  /** Changes that build on something this browser has not sent yet, without a confirmation. */
  readonly incomplete: Uint8Array[] = [];

  /** In the order they came, which is the one Hocuspocus handles them in. */
  private readonly queue: Waiting[] = [];
  private queuedBytes = 0;
  private held: { messages: Uint8Array[]; end: () => void } | null = null;
  /** Resolves when nothing is held. */
  private released: Promise<void> = Promise.resolve();

  constructor(
    readonly address: Address,
    private readonly socket: Socket,
    private readonly terminate: () => void,
    private readonly onEnd: () => void,
    /** So many bytes may wait for a browser that does not take them. */
    private readonly maxUnsent = Infinity,
  ) {}

  get isLetIn(): boolean {
    return !!(this.account ?? this.guest);
  }

  /** Whose rights count, only for one that is let in like the next three. */
  get reader(): Reader {
    return (
      this.account?.actor ?? {
        guestSession: this.guest!.session,
        guestId: this.guest!.id,
      }
    );
  }
  /** The same for all connections of an account or of a guest. */
  get who(): string {
    return this.account?.actor.accountId ?? this.guest!.session;
  }
  /** The same, but nothing secret. */
  get person(): string {
    return this.account?.actor.accountId ?? this.guest!.id;
  }
  /** What AccessWatch asks about. */
  get asOpen(): OpenConnection {
    const { account, guest, address } = this;
    return account
      ? {
          accountId: account.actor.accountId,
          sessionId: account.sessionId,
          address,
        }
      : { guestSession: guest!.session, address };
  }
  /** Whether it gets to know what the others are called. A guest does, but nothing else of them. */
  get seesNames(): boolean {
    return this.canSeeHistory || !!this.guest;
  }

  /** Whether it is not known right now what it may see. */
  get isHeld(): boolean {
    return this.held !== null;
  }

  /** Whether another message about its presence is passed on. */
  mayShare(): boolean {
    const now = Date.now();
    if (now - this.presence.since >= 1_000) {
      this.presence = { since: now, count: 0 };
    }
    return ++this.presence.count <= COLLAB_PRESENCE_PER_SECOND;
  }

  get readyState(): number {
    return this.socket.readyState;
  }

  /** In bytes, what waits for the browser to take it. */
  get unsent(): number {
    return this.socket.bufferedAmount ?? 0;
  }

  /** Only Hocuspocus and this class send, and nothing but bytes. */
  send(message: Uint8Array): void {
    if (this.isEnded) return;
    if (this.held) this.held.messages.push(message);
    else if (this.unsent > this.maxUnsent) {
      this.end(COLLAB_CLOSE.later);
      // Why it ends would only wait behind all that.
      this.terminate();
    } else this.socket.send(message);
  }

  /** Hocuspocus gave up on it, for reasons that are none of the browser. */
  close(): void {
    this.end(COLLAB_CLOSE.later);
  }

  end({ code, reason }: CollabClose): void {
    if (this.isEnded) return;
    this.isEnded = true;
    clearTimeout(this.expiry);
    this.held?.end();
    this.held = null;
    this.socket.close(code, reason);
    setTimeout(this.terminate, CLOSE_MS).unref();
    this.onEnd();
  }

  /** Of a guest: when the link or the session is over, unless told otherwise until then. */
  endAt(time: number): void {
    clearTimeout(this.expiry);
    this.expiry = setTimeout(
      () => this.end(COLLAB_CLOSE.guestEnded),
      time - Date.now(),
    ).unref();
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
   * may still change the document.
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

  /**
   * The browser gets told like after its sign-in, so its provider knows the new scope. `isSure`: also when it stays the
   * same.
   */
  setCanEdit(canEdit: boolean, isSure = false): void {
    if (this.canEdit === canEdit && !isSure) return;
    this.canEdit = canEdit;
    this.incomplete.length = 0;
    this.send(
      new OutgoingMessage(this.address.name)
        .writeAuthenticated(!canEdit)
        .toUint8Array(),
    );
  }

  /** The provider counts only messages it sees as a sign of life, not the pings of a WebSocket. */
  ping(): void {
    this.send(Uint8Array.of(MessageType.Ping));
  }
}
