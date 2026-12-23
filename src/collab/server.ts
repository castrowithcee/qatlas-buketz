import { createServer, type Server } from "node:http";
import {
  Hocuspocus,
  OutgoingMessage,
  type WebSocketLike,
} from "@hocuspocus/server";
import crossws from "crossws/adapters/node";
import { messageYjsSyncStep1, messageYjsUpdate } from "y-protocols/sync";
import * as Y from "yjs";
import { getSessionFor } from "@/lib/auth/access";
import { accountActor, type Actor } from "@/lib/auth/actor";
import { readAuthEnv } from "@/lib/auth/config";
import { errorFields, log } from "@/lib/log";
import {
  checkLiveAccess,
  readLiveContent,
  type StoreLiveResult,
} from "@/lib/pages";
import {
  COLLAB_CLOSE,
  COLLAB_MESSAGE_MAX_BYTES,
  type CollabClose,
} from "@/lib/pages/collab-protocol";
import { FORMAT_VERSION } from "@/lib/pages/format/types";
import { OpenPage } from "./open-page";

/** What is known about a connection. The first two from its start, the rest once it is let in. */
type Context = {
  socket: WebSocketLike;
  pageId: string;
  actor: Actor;
  canEdit: boolean;
  /** Changes that build on something this connection has not sent yet, without a confirmation. */
  waiting: Uint8Array[];
};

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
function end(socket: WebSocketLike, close: CollabClose): never {
  socket.close(close.code, close.reason);
  throw close;
}

export type Collab = {
  server: Server;
  /** Tells that a page has this revision now. */
  pageChanged: (pageId: string, revision: number) => void;
  /** Looks for changes nobody told about. */
  catchUp: () => void;
  stop: () => Promise<void>;
};

export function createCollab(): Collab {
  const { origin } = readAuthEnv().publicUrl;
  /** By ID. A document without an entry could not be loaded. */
  const pages = new Map<string, OpenPage>();

  const hocuspocus = new Hocuspocus<Context>({
    quiet: true,
    // What a message changes is handed out by itself, see OpenPage.
    flushDelay: false,

    async onAuthenticate({
      token,
      documentName,
      request,
      connectionConfig,
      context,
    }) {
      const { socket, pageId } = context;
      // The cookie says who it is, which leaves the token of the protocol for the format.
      if (token !== String(FORMAT_VERSION)) end(socket, COLLAB_CLOSE.format);
      if (documentName !== pageId) end(socket, COLLAB_CLOSE.notFound);
      const admitted = await admit(request.headers, pageId).catch((error) => {
        log("error", "collab sign-in failed", errorFields(error));
        return COLLAB_CLOSE.later;
      });
      if ("code" in admitted) end(socket, admitted);
      connectionConfig.readOnly = !admitted.canEdit;
      return { ...admitted, waiting: [] };
    },

    async onLoadDocument({ document, documentName, context }) {
      try {
        const content = await readLiveContent(context.actor, documentName);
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
        end(context.socket, COLLAB_CLOSE.later);
      }
    },

    async beforeSync({ connection, context, document, type, payload }) {
      if (type === messageYjsSyncStep1) return;
      // Asked by Hocuspocus right after this. Read only it applies nothing of the message and answers
      // that it is not saved. Otherwise it finds everything applied and confirms that.
      connection.readOnly = true;
      if (!context.canEdit) return;
      const { actor, socket, waiting } = context;
      const status = await pages
        .get(document.name)!
        .store(actor, [...waiting, payload])
        .catch((error) => {
          log("error", "change not stored", {
            pageId: document.name,
            ...errorFields(error),
          });
          return end(socket, COLLAB_CLOSE.later);
        });
      if (status === "incomplete") {
        // After a new connection the browser may send what is typed before what was typed offline.
        waiting.push(payload);
        const bytes = waiting.reduce((sum, { length }) => sum + length, 0);
        if (bytes > COLLAB_MESSAGE_MAX_BYTES) {
          end(socket, COLLAB_CLOSE.invalidChange);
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
        end(socket, CLOSE_AFTER[status]);
      }
      connection.readOnly = false;
      waiting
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
      context.socket.close(COLLAB_CLOSE.later.code, COLLAB_CLOSE.later.reason);
    },
  });

  const connections = new WeakMap<
    object,
    ReturnType<typeof hocuspocus.handleConnection>
  >();
  const sockets = crossws({
    serverOptions: { maxPayload: COLLAB_MESSAGE_MAX_BYTES },
    hooks: {
      upgrade({ headers, url }) {
        if (headers.get("origin") !== origin) {
          return new Response(null, { status: 403 });
        }
        if (!pageIdOf(url)) return new Response(null, { status: 404 });
      },
      open(peer) {
        const socket = peer.websocket as WebSocketLike;
        const request = peer.request as Request;
        const start = { socket, pageId: pageIdOf(request.url)! };
        connections.set(
          peer,
          hocuspocus.handleConnection(socket, request, start as Context),
        );
      },
      message(peer, message) {
        connections.get(peer)?.handleMessage(message.uint8Array());
      },
      close(peer, { code = 1005, reason = "" }) {
        connections.get(peer)?.handleClose({ code, reason });
      },
    },
  });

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
    async stop() {
      const closed = new Promise((resolve) => server.close(resolve));
      const { code, reason } = COLLAB_CLOSE.restart;
      sockets.closeAll(code, reason);
      const { promise: late, resolve } = Promise.withResolvers();
      const timer = setTimeout(resolve, 3_000);
      await Promise.race([closed, late]);
      clearTimeout(timer);
      await Promise.all([...pages.values()].map((page) => page.settled()));
    },
  };
}

async function admit(
  headers: Headers,
  pageId: string,
): Promise<{ actor: Actor; canEdit: boolean } | CollabClose> {
  const session = await getSessionFor(headers);
  if (!session) return COLLAB_CLOSE.unauthenticated;
  const actor = accountActor(session.user.id);
  const access = await checkLiveAccess(actor, pageId);
  if (access === null) return COLLAB_CLOSE.notFound;
  if (access === "newer_format") return COLLAB_CLOSE.pageFormat;
  return { actor, canEdit: access === "edit" };
}
