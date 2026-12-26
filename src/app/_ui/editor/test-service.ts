/** Test helper: the service `collab` as a browser sees it, with the page in memory and answers that can be held. */

import { MessageType, OutgoingMessage } from "@hocuspocus/server";
import * as decoding from "lib0/decoding";
import {
  messageYjsSyncStep1,
  readSyncStep1,
  readSyncStep2,
} from "y-protocols/sync";
import * as Y from "yjs";
import {
  COLLAB_CLOSE,
  COLLAB_MESSAGE_MAX_BYTES,
  type CollabClose,
  type CollabProtection,
} from "@/lib/pages/collab-protocol";

type Listener = (event: object) => void;

export class TestService {
  doc = new Y.Doc();
  /** The open connections. */
  readonly sockets = new Set<FakeSocket>();
  /** Changes that came in, for each connection one list. */
  readonly received: Uint8Array[][] = [];
  tokens: string[] = [];
  /** Address and name of the document, for each connection that signs in. */
  documents: string[] = [];
  /** Of the own presence, how often it was set when it came in. */
  clocks: number[] = [];
  scope: "readonly" | "read-write" = "read-write";
  /** Told to who may only read because of it. */
  protection: CollabProtection = "none";
  isReachable = true;
  /** Whether changes are stored and confirmed. */
  isStoring = true;
  /** Only for a board: which document it is. A connection that has another one ends. */
  generation: number | null = null;
  /** Ends each connection that asks to be let in. */
  refusal: CollabClose | null = null;

  readonly WebSocket = ((service: TestService) =>
    class extends FakeSocket {
      constructor(url: string) {
        super(service, url);
      }
    })(this);

  close(close: { code: number; reason: string }) {
    for (const socket of [...this.sockets]) socket.end(close);
  }

  /** The page is locked, or can be written in again. */
  lock(isLocked: boolean) {
    this.protect(isLocked ? "locked" : "none", !isLocked);
  }

  protect(protection: CollabProtection, canWrite: boolean) {
    this.protection = protection;
    for (const socket of this.sockets) {
      socket.answer((it) => it.writeStateless(told(protection)));
    }
    this.authorize(canWrite ? "read-write" : "readonly");
  }

  /** The right to edit is gone or back. */
  authorize(scope: TestService["scope"]) {
    this.scope = scope;
    for (const socket of this.sockets) {
      socket.answer((it) => it.writeAuthenticated(scope === "readonly"));
    }
  }
}

const told = (protection: CollabProtection) =>
  JSON.stringify({ type: "protection", protection });

class FakeSocket {
  readyState = 0;
  private readonly listeners = new Map<string, Set<Listener>>();
  private readonly changes: Uint8Array[] = [];

  constructor(
    private readonly service: TestService,
    private readonly url: string,
  ) {
    setTimeout(() => {
      if (!service.isReachable) return this.end({ code: 1006, reason: "" });
      this.readyState = 1;
      service.sockets.add(this);
      service.received.push(this.changes);
      this.emit("open", {});
    });
  }

  addEventListener(type: string, listener: Listener) {
    const known = this.listeners.get(type) ?? new Set();
    this.listeners.set(type, known.add(listener));
  }
  removeEventListener(type: string, listener: Listener) {
    this.listeners.get(type)?.delete(listener);
  }
  private emit(type: string, event: object) {
    for (const listener of [...(this.listeners.get(type) ?? [])]) {
      listener(event);
    }
  }

  end({ code, reason }: { code: number; reason: string }) {
    if (this.readyState === 3) return;
    this.readyState = 3;
    this.service.sockets.delete(this);
    this.emit("close", { code, reason });
  }
  close() {
    this.end({ code: 1000, reason: "" });
  }

  private name = "";
  answer(write: (message: OutgoingMessage) => OutgoingMessage) {
    const data = write(new OutgoingMessage(this.name)).toUint8Array();
    setTimeout(() => {
      if (this.readyState === 1) this.emit("message", { data: data.slice() });
    });
  }

  send(message: Uint8Array) {
    const { service } = this;
    if (message.length > COLLAB_MESSAGE_MAX_BYTES) {
      return void setTimeout(() => this.end({ code: 1009, reason: "" }));
    }
    const decoder = decoding.createDecoder(message);
    this.name = decoding.readVarString(decoder);
    const type = decoding.readVarUint(decoder);
    if (type === MessageType.Auth) {
      decoding.readVarUint(decoder);
      const token = decoding.readVarString(decoder);
      service.tokens.push(token);
      service.documents.push(`${new URL(this.url).pathname} ${this.name}`);
      const { refusal } = service;
      if (refusal) return void setTimeout(() => this.end(refusal));
      this.answer((it) => it.writeAuthenticated(service.scope === "readonly"));
      const { protection } = service;
      if (protection !== "none") {
        this.answer((it) => it.writeStateless(told(protection)));
      }
      const { generation } = service;
      if (generation !== null) {
        const [, known] = token.split(":");
        if (known !== undefined && known !== String(generation)) {
          return void setTimeout(() => this.end(COLLAB_CLOSE.generation));
        }
        const told = JSON.stringify({ type: "generation", generation });
        this.answer((it) => it.writeStateless(told));
      }
    }
    if (type === MessageType.Awareness) {
      const update = decoding.createDecoder(
        decoding.readVarUint8Array(decoder),
      );
      // One client with its ID and clock.
      decoding.readVarUint(update);
      decoding.readVarUint(update);
      service.clocks.push(decoding.readVarUint(update));
    }
    if (type !== MessageType.Sync) return;
    if (decoding.readVarUint(decoder) === messageYjsSyncStep1) {
      this.answer((it) =>
        it.createSyncMessage().writeFirstSyncStepFor(service.doc as never),
      );
      this.answer((it) => {
        it.createSyncMessage();
        readSyncStep1(decoder, it.encoder, service.doc);
        return it;
      });
      return;
    }
    this.changes.push(decoding.readVarUint8Array(decoding.clone(decoder)));
    if (!service.isStoring) return;
    if (service.scope === "readonly") {
      const update = this.changes.at(-1)!;
      const isKnown = Y.snapshotContainsUpdate(Y.snapshot(service.doc), update);
      this.answer((it) => it.writeSyncStatus(isKnown));
      return;
    }
    readSyncStep2(decoder, service.doc, this);
    this.answer((it) => it.writeSyncStatus(true));
  }
}
