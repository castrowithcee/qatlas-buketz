import { createServer, type Server } from "node:http";
import {
  Hocuspocus,
  MessageType,
  OutgoingMessage,
  type Connection,
} from "@hocuspocus/server";
import crossws from "crossws/adapters/node";
import * as decoding from "lib0/decoding";
import { messageYjsSyncStep1, messageYjsUpdate } from "y-protocols/sync";
import { getSessionFor } from "@/lib/auth/access";
import { accountActor, type Actor } from "@/lib/auth/actor";
import { readAuthEnv } from "@/lib/auth/config";
import { errorFields, log } from "@/lib/log";
import type { StoreLiveResult } from "@/lib/pages";
import { sessionOrAddressLimit } from "@/lib/rate-limit/clients";
import { memoryLimit } from "@/lib/rate-limit/memory";
import {
  COLLAB_CLOSE,
  COLLAB_HEARTBEAT_MS,
  COLLAB_MESSAGE_MAX_BYTES,
  COLLAB_PRESENCE_MAX_BYTES,
  COLLAB_SIGN_IN_MAX_BYTES,
  collabTaskName,
  type CollabClose,
} from "@/lib/pages/collab-protocol";
import { FORMAT_VERSION } from "@/lib/pages/format/types";
import { AccessWatch } from "./access";
import {
  checkConnections,
  DOCUMENTS,
  idField,
  readAddress,
  type Address,
} from "./documents";
import { OpenPage } from "./open-page";
import { Peer, type QueueLimit, type Waiting } from "./peer";
import {
  filterPresence,
  joinPage,
  shareNames,
  tellAgentChanges,
} from "./presence";

const LIMITS = {
  connections: 1_000,
  connectionsPerPage: 200,
  /** Connections that are not let in yet, and how long they have for that. */
  strangers: 500,
  signInMs: 10_000,
  signInQueue: { messages: 100, bytes: COLLAB_SIGN_IN_MAX_BYTES } as QueueLimit,
  queue: { messages: 1_000, bytes: 4 * COLLAB_MESSAGE_MAX_BYTES } as QueueLimit,
  heartbeatMs: COLLAB_HEARTBEAT_MS,
};

type Context = { peer: Peer };

const CLOSE_AFTER: Record<
  Exclude<StoreLiveResult["status"], "stored" | "incomplete">,
  CollabClose
> = {
  forbidden: COLLAB_CLOSE.forbidden,
  not_found: COLLAB_CLOSE.notFound,
  invalid_change: COLLAB_CLOSE.invalidChange,
  page_too_large: COLLAB_CLOSE.pageTooLarge,
  unknown_target: COLLAB_CLOSE.unknownTarget,
};

/**
 * Closes the socket itself, not only the document in it: only then the browser comes back. Hocuspocus
 * then needs an error to go no further with the message.
 */
function end(peer: Peer, close: CollabClose): never {
  peer.end(close);
  throw close;
}

/** The document a message is for, what kind of message it is, and its change of the document. */
function readMessage(message: Uint8Array) {
  try {
    const decoder = decoding.createDecoder(message);
    const address = decoding.readVarString(decoder);
    const type = decoding.readVarUint(decoder) as MessageType;
    const isChange =
      (type === MessageType.Sync || type === MessageType.SyncReply) &&
      decoding.readVarUint(decoder) !== messageYjsSyncStep1;
    const change = isChange ? decoding.readVarUint8Array(decoder) : null;
    return { address, type, change };
  } catch {
    return null;
  }
}

export type Collab = {
  server: Server;
  /** Tells that a page has this revision now. */
  pageChanged: (pageId: string, revision: number) => void;
  /** The same for the description of a task. */
  taskChanged: (taskId: string, revision: number) => void;
  /** Looks for changes nobody told about. */
  catchUp: () => void;
  /** Tells that this account, or somebody in this workspace, may have lost a right. */
  accessChanged: (id?: string) => void;
  stop: () => Promise<void>;
};

export function createCollab(overrides: Partial<typeof LIMITS> = {}): Collab {
  const limits = { ...LIMITS, ...overrides };
  const { origin } = readAuthEnv().publicUrl;
  const watch = new AccessWatch(checkConnections, (peer) =>
    shareNames(peer, othersOn(peer.address, peer)),
  );
  /** In the order they came. */
  const strangers = new Set<Peer>();
  /** By the name of the document. One without an entry could not be loaded. */
  const pages = new Map<string, OpenPage>();

  /** Who else is let in to a page or description. */
  function othersOn({ name }: Address, but?: Peer) {
    const others: Peer[] = [];
    watch.forEach((peer) => {
      if (peer.address.name === name && peer !== but) others.push(peer);
    });
    return others;
  }

  /** Tells everybody there what agents have changed in the revisions that just came. */
  async function reportAgents(address: Address, after: number, upTo: number) {
    try {
      const { readAgentChanges } = DOCUMENTS[address.kind];
      const changes = await readAgentChanges(address.id, after, upTo);
      tellAgentChanges(othersOn(address), changes);
    } catch (error) {
      // Only the mark is lost, the change itself is there.
      log("error", "agent changes not told", errorFields(error));
    }
  }

  const hocuspocus = new Hocuspocus<Context>({
    quiet: true,
    // What a message changes is handed out by itself, see OpenPage.
    flushDelay: false,
    // For who answers the pings of the WebSocket, but not those of the protocol.
    timeout: 2 * limits.heartbeatMs,

    async onAuthenticate({ token, request, connectionConfig, context }) {
      const { peer } = context;
      // The cookie says who it is, which leaves the token of the protocol for the format.
      if (token !== String(FORMAT_VERSION)) end(peer, COLLAB_CLOSE.format);
      const admitted = await admit(request.headers, peer.address).catch(
        (error) => {
          log("error", "collab sign-in failed", errorFields(error));
          return COLLAB_CLOSE.later;
        },
      );
      if ("code" in admitted) end(peer, admitted);
      if (peer.isEnded) throw COLLAB_CLOSE.later;
      if (
        watch.count >= limits.connections ||
        watch.countOf(peer.address) >= limits.connectionsPerPage
      ) {
        log("warn", "collab full", { count: watch.count });
        end(peer, COLLAB_CLOSE.full);
      }
      strangers.delete(peer);
      peer.account = admitted;
      peer.canEdit = admitted.canEdit;
      peer.limitMessage(COLLAB_MESSAGE_MAX_BYTES);
      watch.add(peer);
      joinPage(peer, othersOn(peer.address, peer));
      connectionConfig.readOnly = !admitted.canEdit;
    },

    async onLoadDocument({ document, documentName, context: { peer } }) {
      const { address } = peer;
      try {
        const content = await DOCUMENTS[address.kind].read(
          peer.account!.actor,
          address.id,
        );
        if (!content) return;
        const page = new OpenPage(
          document,
          address,
          content,
          (after, upTo) => void reportAgents(address, after, upTo),
        );
        pages.set(documentName, page);
        document.on("destroy", () => {
          if (pages.get(documentName) === page) pages.delete(documentName);
        });
      } catch (error) {
        log("error", "page not opened", {
          ...idField(address),
          ...errorFields(error),
        });
      }
    },

    async connected({ connection }) {
      // What was stored between reading the page and now was told to nobody.
      void catchUp(pages.get(connection.document.name));
    },

    async beforeHandleMessage({ document, context }) {
      if (pages.get(document.name)?.document !== document) {
        end(context.peer, COLLAB_CLOSE.later);
      }
      if (!(await context.peer.mayGoOn())) throw COLLAB_CLOSE.later;
    },

    async afterHandleMessage({ context }) {
      context.peer.done();
    },

    async beforeSync({ connection, context: { peer }, document, type }) {
      if (type === messageYjsSyncStep1) return;
      // Asked by Hocuspocus right after this. Read only it applies nothing of the message and answers
      // that it is not saved. Otherwise it finds everything applied and confirms that.
      connection.readOnly = true;
      const { incomplete } = peer;
      if (!peer.isStored && !(await store(peer, pages.get(document.name)!))) {
        if (incomplete.length > 0 && type === messageYjsUpdate) {
          peer.send(
            new OutgoingMessage(peer.address.name)
              .createSyncMessage()
              .writeFirstSyncStepFor(document)
              .toUint8Array(),
          );
        }
        return;
      }
      connection.readOnly = false;
      const confirm = new OutgoingMessage(peer.address.name).writeSyncStatus(
        true,
      );
      incomplete.splice(0).forEach(() => peer.send(confirm.toUint8Array()));
    },

    async beforeHandleAwareness({
      states,
      removedClients,
      document,
      context,
      transactionOrigin,
    }) {
      const origin = transactionOrigin as { connection: Connection };
      filterPresence(
        context!.peer,
        document.getClients(origin.connection),
        document,
        states,
        removedClients,
      );
    },

    async onDisconnect({ context }) {
      // Without its document the connection is of no use, whoever gave up on it.
      context.peer.end(COLLAB_CLOSE.later);
    },
  });

  /**
   * Stores the change that is handled now, and with it what the same browser has sent meanwhile.
   * False when it is not stored, but the connection goes on.
   */
  async function store(peer: Peer, page: OpenPage): Promise<boolean> {
    let hasAsked = false;
    for (;;) {
      if (!(await peer.mayGoOn())) throw COLLAB_CLOSE.later;
      if (!peer.canEdit) return false;
      let bundle: Waiting[] = [];
      const status = await page
        .store(peer.account!.actor, peer.key, () => {
          bundle = peer.bundle();
          const changes = bundle.map(({ change }) => change!);
          return changes.length > 0 ? [...peer.incomplete, ...changes] : [];
        })
        .catch((error) => {
          log("error", "change not stored", {
            ...idField(peer.address),
            ...errorFields(error),
          });
          return end(peer, COLLAB_CLOSE.later);
        });
      // Whether it may still do that was asked while it waited for its turn.
      if (status === null) continue;
      if (status === "stored") {
        for (const waiting of bundle) waiting.isStored = true;
        return true;
      }
      if (status === "not_found" && peer.address.kind === "task" && !hasAsked) {
        // In the trash it can still be read, so the rights decide what becomes of the connection.
        hasAsked = true;
        watch.changed(peer.account!.actor.accountId);
        continue;
      }
      if (
        bundle.length > 1 &&
        status !== "forbidden" &&
        status !== "not_found"
      ) {
        // What is wrong with one of them must not concern the others, so each is tried by itself.
        for (const waiting of bundle) waiting.isAlone = true;
        continue;
      }
      if (status !== "incomplete") {
        log("warn", "change refused", { ...idField(peer.address), status });
        end(peer, CLOSE_AFTER[status]);
      }
      // After a new connection the browser may send what is typed before what was typed offline.
      peer.incomplete.push(bundle[0]!.change!);
      const bytes = peer.incomplete.reduce(
        (sum, { length }) => sum + length,
        0,
      );
      if (bytes > COLLAB_MESSAGE_MAX_BYTES) {
        end(peer, COLLAB_CLOSE.invalidChange);
      }
      return false;
    }
  }

  /** Attempts to connect. */
  const refusedFor = memoryLimit();
  const connections = new WeakMap<
    object,
    { peer: Peer; client: ReturnType<typeof hocuspocus.handleConnection> }
  >();
  const sockets = crossws({
    serverOptions: { maxPayload: COLLAB_MESSAGE_MAX_BYTES },
    // Sends pings as well and drops who has not answered one by the next.
    idleTimeout: limits.heartbeatMs / 1_000,
    hooks: {
      upgrade({ headers, url }) {
        if (headers.get("origin") !== origin) {
          return new Response(null, { status: 403 });
        }
        if (!readAddress(url)) return new Response(null, { status: 404 });
        const { key, capacity } = sessionOrAddressLimit(headers);
        const seconds = refusedFor(key, capacity);
        if (seconds > 0) {
          // To the browser a connection that failed, so it comes back by itself.
          return new Response(null, {
            status: 429,
            headers: { "Retry-After": String(Math.ceil(seconds)) },
          });
        }
      },
      open(socket) {
        const request = socket.request as Request;
        const peer: Peer = new Peer(
          readAddress(request.url)!,
          socket.websocket as ConstructorParameters<typeof Peer>[1],
          () => socket.terminate(),
          () => watch.delete(peer),
        );
        peer.limitMessage(COLLAB_SIGN_IN_MAX_BYTES);
        const client = hocuspocus.handleConnection(peer, request, { peer });
        connections.set(socket, { peer, client });
        setTimeout(() => {
          if (!peer.account) peer.end(COLLAB_CLOSE.later);
        }, limits.signInMs).unref();
        strangers.add(peer);
        if (strangers.size > limits.strangers) dropStranger();
      },
      message(socket, message) {
        const { peer, client } = connections.get(socket)!;
        if (peer.isEnded) return;
        const data = message.uint8Array();
        if (data.length === 1 && data[0] === MessageType.Pong) {
          client.touch();
          return;
        }
        const read = readMessage(data);
        if (!read) return peer.end(COLLAB_CLOSE.invalidChange);
        // One document for each socket, and one session of it.
        if (read.address !== peer.address.name) {
          return peer.end(COLLAB_CLOSE.notFound);
        }
        if (
          read.type === MessageType.Awareness &&
          data.length > COLLAB_PRESENCE_MAX_BYTES
        ) {
          return;
        }
        if (read.type === MessageType.Auth && !peer.hasAsked) {
          peer.hasAsked = true;
        } else if (
          !peer.take(
            data,
            read.change,
            peer.account ? limits.queue : limits.signInQueue,
          )
        ) {
          return peer.end(COLLAB_CLOSE.later);
        }
        client.handleMessage(data);
      },
      close(socket, { code = 1005, reason = "" }) {
        const { peer, client } = connections.get(socket)!;
        strangers.delete(peer);
        // Of somebody who was let in, what has arrived is still stored. onDisconnect comes after that.
        if (!peer.account) peer.end(COLLAB_CLOSE.later);
        client.handleClose({ code, reason });
      },
    },
  });

  /**
   * The oldest that has not even asked to be let in, so nobody can take all places for long. Who has
   * asked gets an answer soon and leaves the place then.
   */
  function dropStranger() {
    for (const peer of strangers) {
      if (peer.hasAsked && !peer.isEnded) continue;
      strangers.delete(peer);
      peer.drop();
      return;
    }
  }

  const heartbeat = setInterval(
    () => watch.forEach((peer) => peer.ping()),
    limits.heartbeatMs,
  );

  const server = createServer(({ url }, response) => {
    response.writeHead(url === "/health" ? 200 : 404).end();
  });
  server.on("upgrade", (request, socket, head) => {
    // Without a listener a connection that breaks now would end the process.
    socket.on("error", () => {});
    void sockets.handleUpgrade(request, socket, head);
  });

  async function catchUp(page: OpenPage | undefined, revision?: number) {
    try {
      await page?.catchUp(revision);
    } catch (error) {
      // Tried again with the next change, the next connection to the database or the next round.
      log("error", "changes not read", errorFields(error));
    }
  }

  return {
    server,
    pageChanged: (pageId, revision) =>
      void catchUp(pages.get(pageId), revision),
    taskChanged: (taskId, revision) =>
      void catchUp(pages.get(collabTaskName(taskId)), revision),
    catchUp: () => {
      for (const page of pages.values()) void catchUp(page);
    },
    accessChanged: (id) => watch.changed(id),
    async stop() {
      clearInterval(heartbeat);
      const closed = new Promise((resolve) => server.close(resolve));
      const { code, reason } = COLLAB_CLOSE.restart;
      sockets.closeAll(code, reason);
      const { promise: late, resolve } = Promise.withResolvers();
      const timer = setTimeout(resolve, 3_000);
      await Promise.race([closed, late]);
      clearTimeout(timer);
      await Promise.all([...pages.values()].map((page) => page.settled()));
      watch.stop();
    },
  };
}

async function admit(
  headers: Headers,
  { kind, id }: Address,
): Promise<
  | { actor: Actor; sessionId: string; name: string; canEdit: boolean }
  | CollabClose
> {
  const session = await getSessionFor(headers);
  if (!session) return COLLAB_CLOSE.unauthenticated;
  const actor = accountActor(session.user.id);
  const access = await DOCUMENTS[kind].checkAccess(actor, id);
  if (access === null) return COLLAB_CLOSE.notFound;
  if (access === "newer_format") return COLLAB_CLOSE.pageFormat;
  return {
    actor,
    sessionId: session.session.id,
    name: session.user.name,
    canEdit: access === "edit",
  };
}
