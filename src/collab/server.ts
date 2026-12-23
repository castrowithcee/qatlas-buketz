import { createServer, type Server } from "node:http";
import { Hocuspocus, MessageType, OutgoingMessage } from "@hocuspocus/server";
import crossws from "crossws/adapters/node";
import * as decoding from "lib0/decoding";
import { messageYjsSyncStep1, messageYjsUpdate } from "y-protocols/sync";
import * as Y from "yjs";
import { getSessionFor } from "@/lib/auth/access";
import { accountActor, type Actor } from "@/lib/auth/actor";
import { readAuthEnv } from "@/lib/auth/config";
import { errorFields, log } from "@/lib/log";
import {
  checkLiveAccess,
  checkLiveConnections,
  readLiveContent,
  type StoreLiveResult,
} from "@/lib/pages";
import {
  COLLAB_CLOSE,
  COLLAB_HEARTBEAT_MS,
  COLLAB_MESSAGE_MAX_BYTES,
  COLLAB_SIGN_IN_MAX_BYTES,
  type CollabClose,
} from "@/lib/pages/collab-protocol";
import { FORMAT_VERSION } from "@/lib/pages/format/types";
import { AccessWatch } from "./access";
import { OpenPage } from "./open-page";
import { Peer, type QueueLimit } from "./peer";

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

const PATH =
  /^\/collab\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/;
const pageIdOf = (url: string) => PATH.exec(new URL(url).pathname)?.[1];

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

/** The document a message is for, and what kind of message it is. */
function readHeader(message: Uint8Array) {
  try {
    const decoder = decoding.createDecoder(message);
    const address = decoding.readVarString(decoder);
    return { address, type: decoding.readVarUint(decoder) as MessageType };
  } catch {
    return null;
  }
}

export type Collab = {
  server: Server;
  /** Tells that a page has this revision now. */
  pageChanged: (pageId: string, revision: number) => void;
  /** Looks for changes nobody told about. */
  catchUp: () => void;
  /** Tells that this account, or somebody in this workspace, may have lost a right. */
  accessChanged: (id?: string) => void;
  stop: () => Promise<void>;
};

export function createCollab(overrides: Partial<typeof LIMITS> = {}): Collab {
  const limits = { ...LIMITS, ...overrides };
  const { origin } = readAuthEnv().publicUrl;
  const watch = new AccessWatch(checkLiveConnections);
  /** In the order they came. */
  const strangers = new Set<Peer>();
  /** By ID. A document without an entry could not be loaded. */
  const pages = new Map<string, OpenPage>();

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
      const admitted = await admit(request.headers, peer.pageId).catch(
        (error) => {
          log("error", "collab sign-in failed", errorFields(error));
          return COLLAB_CLOSE.later;
        },
      );
      if ("code" in admitted) end(peer, admitted);
      if (peer.isEnded) throw COLLAB_CLOSE.later;
      if (
        watch.count >= limits.connections ||
        watch.countOf(peer.pageId) >= limits.connectionsPerPage
      ) {
        log("warn", "collab full", { count: watch.count });
        end(peer, COLLAB_CLOSE.full);
      }
      strangers.delete(peer);
      peer.account = admitted;
      peer.canEdit = admitted.canEdit;
      peer.limitMessage(COLLAB_MESSAGE_MAX_BYTES);
      watch.add(peer);
      connectionConfig.readOnly = !admitted.canEdit;
    },

    async onLoadDocument({ document, documentName, context }) {
      try {
        const content = await readLiveContent(
          context.peer.account!.actor,
          documentName,
        );
        if (!content) return;
        document.transact(() => {
          for (const update of content.updates) Y.applyUpdate(document, update);
        });
        const page = new OpenPage(document, content.revision);
        pages.set(documentName, page);
        document.on("destroy", () => {
          if (pages.get(documentName) === page) pages.delete(documentName);
        });
      } catch (error) {
        log("error", "page not opened", {
          pageId: documentName,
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

    async afterHandleMessage({ context, update }) {
      context.peer.done(update);
    },

    async beforeSync({ connection, context, document, type, payload }) {
      if (type === messageYjsSyncStep1) return;
      // Asked by Hocuspocus right after this. Read only it applies nothing of the message and answers
      // that it is not saved. Otherwise it finds everything applied and confirms that.
      connection.readOnly = true;
      const { peer } = context;
      if (!peer.canEdit) return;
      const { incomplete } = peer;
      const status = await pages
        .get(document.name)!
        .store(peer.account!.actor, [...incomplete, payload])
        .catch((error) => {
          log("error", "change not stored", {
            pageId: document.name,
            ...errorFields(error),
          });
          return end(peer, COLLAB_CLOSE.later);
        });
      if (status === "incomplete") {
        // After a new connection the browser may send what is typed before what was typed offline.
        incomplete.push(payload);
        const bytes = incomplete.reduce((sum, { length }) => sum + length, 0);
        if (bytes > COLLAB_MESSAGE_MAX_BYTES) {
          end(peer, COLLAB_CLOSE.invalidChange);
        }
        if (type === messageYjsUpdate) {
          connection.send(
            new OutgoingMessage(connection.messageAddress)
              .createSyncMessage()
              .writeFirstSyncStepFor(document)
              .toUint8Array(),
          );
        }
        return;
      }
      if (status !== "stored") {
        log("warn", "change refused", { pageId: document.name, status });
        end(peer, CLOSE_AFTER[status]);
      }
      connection.readOnly = false;
      incomplete
        .splice(0)
        .forEach(() =>
          connection.send(
            new OutgoingMessage(connection.messageAddress)
              .writeSyncStatus(true)
              .toUint8Array(),
          ),
        );
    },

    // Nobody shows yet who else is there, so nothing a browser says about itself is passed on.
    async beforeHandleAwareness({ states, removedClients }) {
      states.clear();
      removedClients.clear();
    },

    async onDisconnect({ context }) {
      // Without its document the connection is of no use, whoever gave up on it.
      context.peer.end(COLLAB_CLOSE.later);
    },
  });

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
        if (!pageIdOf(url)) return new Response(null, { status: 404 });
      },
      open(socket) {
        const request = socket.request as Request;
        const peer: Peer = new Peer(
          pageIdOf(request.url)!,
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
        const header = readHeader(data);
        if (!header) return peer.end(COLLAB_CLOSE.invalidChange);
        // One document for each socket, and one session of it.
        if (header.address !== peer.pageId) {
          return peer.end(COLLAB_CLOSE.notFound);
        }
        if (header.type === MessageType.Auth && !peer.hasAsked) {
          peer.hasAsked = true;
        } else if (
          !peer.take(data, peer.account ? limits.queue : limits.signInQueue)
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
  pageId: string,
): Promise<
  { actor: Actor; sessionId: string; canEdit: boolean } | CollabClose
> {
  const session = await getSessionFor(headers);
  if (!session) return COLLAB_CLOSE.unauthenticated;
  const actor = accountActor(session.user.id);
  const access = await checkLiveAccess(actor, pageId);
  if (access === null) return COLLAB_CLOSE.notFound;
  if (access === "newer_format") return COLLAB_CLOSE.pageFormat;
  return { actor, sessionId: session.session.id, canEdit: access === "edit" };
}
