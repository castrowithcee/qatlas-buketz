import {
  HocuspocusProvider,
  HocuspocusProviderWebsocket,
  type ConstructableOutgoingMessage,
} from "@hocuspocus/provider";
import * as decoding from "lib0/decoding";
import * as encoding from "lib0/encoding";
import { messageYjsSyncStep1, writeUpdate } from "y-protocols/sync";
import * as Y from "yjs";
import { COLLAB_CLOSE, COLLAB_SILENCE_MS } from "@/lib/pages/collab-protocol";
import { FORMAT_VERSION } from "@/lib/pages/format/types";
import { countTogether, PART_BYTES } from "./change-parts";

/** How long input is collected before it is sent. */
const COLLECT_MS = 100;
const RETRY_MS = 1_000;
const RETRY_MAX_MS = 30_000;
/** A connection that lasted this long was a good one. */
const LASTING_MS = 30_000;
const MESSAGE_SYNC = 0;
/** Of a WebSocket. */
export const OPEN = 1;
/** Closed by the WebSocket itself: a message was too large. */
export const TOO_LARGE_CODE = 1009;

const COMES_BACK: number[] = [
  COLLAB_CLOSE.restart.code,
  COLLAB_CLOSE.later.code,
];
/** The service has said that trying again is of no use. Whatever else ends a connection is an interruption. */
export const isFinal = (code: number) =>
  code === TOO_LARGE_CODE ||
  (!COMES_BACK.includes(code) &&
    Object.values(COLLAB_CLOSE).some((close) => close.code === code));

/** Comes back later each time and at another time than every other browser. */
export class PageSocket extends HocuspocusProviderWebsocket {
  constructor(
    origin: string,
    path: string,
    { WebSocketPolyfill }: { WebSocketPolyfill?: unknown } = {},
  ) {
    let failures = 0;
    let since = Infinity;
    super({
      url: origin.replace(/^http/, "ws") + path,
      WebSocketPolyfill,
      messageReconnectTimeout: COLLAB_SILENCE_MS,
      minDelay: RETRY_MS,
      maxDelay: RETRY_MAX_MS,
      onConnect: () => (since = Date.now()),
      onClose: ({ event: { code } }) => {
        if (isFinal(code)) return this.disconnect();
        if (Date.now() - since > LASTING_MS) failures = 0;
        since = Infinity;
        const delay = Math.min(RETRY_MS * 2 ** failures++, RETRY_MAX_MS / 2);
        // Below `minDelay` or with a fraction the socket would silently never come back.
        this.setConfiguration({
          delay: Math.round(delay * (1 + Math.random())),
        });
      },
    });
  }
}

/**
 * Knows which changes of this browser the service has stored. The provider only counts them, and that count does not
 * survive an interruption.
 */
export class PageProvider extends HocuspocusProvider {
  /** Not confirmed, the oldest first. */
  private changes: Uint8Array[] = [];
  /** For each message on its way that has changes: how many of `changes` it brings, counted from the first. */
  private sent: number[] = [];
  /** Whether everything from before has been sent. Until then a new change waits behind it. */
  private hasCaughtUp = false;

  constructor(
    private readonly pageSocket: PageSocket,
    /** Of the document in the protocol. */
    name: string,
    document: Y.Doc,
    private readonly hooks: {
      /** Something was changed here or confirmed. */
      onChanges: () => void;
      /** Asked for each connection before anything is sent. False when the caller has ended it. */
      mayConnect: () => Promise<boolean>;
      /** What to sign in with, asked like the one above. The format of a page without it. */
      token?: () => string;
    },
  ) {
    super({
      websocketProvider: pageSocket,
      name,
      document,
      // The cookie says who it is, which leaves the token for the format.
      token: async () =>
        (await hooks.mayConnect())
          ? (hooks.token?.() ?? String(FORMAT_VERSION))
          : new Promise<never>(() => {}),
      flushDelay: COLLECT_MS,
    });
  }

  get unconfirmed(): readonly Uint8Array[] {
    return this.changes;
  }

  override documentUpdateHandler(update: Uint8Array, origin: unknown) {
    if (origin === this) return;
    this.changes.push(update);
    if (this.hasCaughtUp) super.documentUpdateHandler(update, origin);
    this.hooks.onChanges();
  }

  override send(
    message: ConstructableOutgoingMessage,
    content: { update?: Uint8Array; encoder?: encoding.Encoder },
  ) {
    // Otherwise the socket keeps it for the next connection, where nobody expects its confirmation.
    if (this.pageSocket.webSocket?.readyState !== OPEN) return;
    const { update, encoder } = content;
    // The answer to what the service has is a finished message.
    const answer = encoder && encoding.toUint8Array(encoder);
    const change = update ?? (answer && hasChange(answer) ? answer : null);
    if (change) {
      // Comes with the parts that are still to be sent.
      if (update && !this.hasCaughtUp) return;
      if (change.length > PART_BYTES) {
        return this.sendPart(update ? (this.sent.at(-1) ?? 0) : 0);
      }
      this.hasCaughtUp = true;
      this.sent.push(this.changes.length);
    }
    super.send(message, content);
  }

  /**
   * Sends as many changes as fit into one message. The next part waits for the confirmation: only so much may wait at
   * the service, and what is confirmed does not have to be sent again after an interruption.
   */
  private sendPart(from: number) {
    const rest = this.changes.slice(from);
    const count = countTogether(rest);
    this.hasCaughtUp = count === rest.length;
    this.sent.push(from + count);
    const encoder = encoding.createEncoder();
    encoding.writeVarString(encoder, this.effectiveName);
    encoding.writeVarUint(encoder, MESSAGE_SYNC);
    writeUpdate(encoder, Y.mergeUpdates(rest.slice(0, count)));
    this.pageSocket.send(encoding.toUint8Array(encoder));
  }

  /** The service confirms messages in the order they were sent. */
  override decrementUnsyncedChanges() {
    super.decrementUnsyncedChanges();
    const count = this.sent.shift() ?? 0;
    this.changes = this.changes.slice(count);
    this.sent = this.sent.map((it) => Math.max(0, it - count));
    if (
      !this.hasCaughtUp &&
      this.sent.length === 0 &&
      this.changes.length > 0
    ) {
      this.incrementUnsyncedChanges();
      this.sendPart(0);
    }
    this.hooks.onChanges();
  }

  override onClose() {
    super.onClose();
    this.hasCaughtUp = false;
    this.sent = [];
  }
}

function hasChange(message: Uint8Array): boolean {
  const decoder = decoding.createDecoder(message);
  decoding.readVarString(decoder);
  return (
    decoding.readVarUint(decoder) === MESSAGE_SYNC &&
    decoding.readVarUint(decoder) !== messageYjsSyncStep1
  );
}
