import { createServer, type Server } from "node:http";
import {
  Hocuspocus,
  MessageType,
  OutgoingMessage,
  type Connection,
  type Document,
} from "@hocuspocus/server";
import crossws from "crossws/adapters/node";
import * as decoding from "lib0/decoding";
import { messageYjsSyncStep1, messageYjsUpdate } from "y-protocols/sync";
import { getSessionFor } from "@/lib/auth/access";
import { accountActor } from "@/lib/auth/actor";
import { readAuthEnv } from "@/lib/auth/config";
import {
  readGuestBoard,
  readGuestClients,
  readLiveBoard,
  refuseGuest,
} from "@/lib/boards";
import { MAX_STATE_BYTES } from "@/lib/boards/format";
import { errorFields, log } from "@/lib/log";
import type { StoreLiveResult } from "@/lib/pages";
import {
  guestConnectLimit,
  sessionOrAddressLimit,
} from "@/lib/rate-limit/clients";
import { memoryLimit } from "@/lib/rate-limit/memory";
import {
  COLLAB_CLOSE,
  COLLAB_HEARTBEAT_MS,
  COLLAB_MESSAGE_MAX_BYTES,
  COLLAB_PRESENCE_MAX_BYTES,
  COLLAB_SIGN_IN_MAX_BYTES,
  collabBoardName,
  collabTaskName,
  type CollabClose,
} from "@/lib/pages/collab-protocol";
import { AccessWatch } from "./access";
import {
  checkConnections,
  DOCUMENTS,
  idField,
  readAddress,
  readToken,
  type Address,
  type Reader,
} from "./documents";
import { admitGuest, isFullFor, type Guest } from "./guests";
import { OpenBoard, type StoreBoardStatus } from "./open-board";
import type { OpenDocument } from "./open-document";
import { OpenPage } from "./open-page";
import { Peer, type QueueLimit, type Waiting } from "./peer";
import {
  filterPresence,
  joinPage,
  shareNames,
  tell,
  tellAgentChanges,
} from "./presence";

const LIMITS = {
  connections: 1_000,
  connectionsPerPage: 200,
  /** Connections that are not let in yet, and how long they have for that. */
  strangers: 500,
  /** The same for guests of boards. How many are let in stands in GUEST_LIMITS, beside these here. */
  strangeGuests: 100,
  signInMs: 10_000,
  signInQueue: { messages: 100, bytes: COLLAB_SIGN_IN_MAX_BYTES } as QueueLimit,
  queue: { messages: 1_000, bytes: 4 * COLLAB_MESSAGE_MAX_BYTES } as QueueLimit,
  guestQueue: {
    messages: 1_000,
    bytes: 2 * COLLAB_MESSAGE_MAX_BYTES,
  } as QueueLimit,
  /** Bytes that wait for a browser: a whole board, and what others do until that has arrived. */
  unsent: MAX_STATE_BYTES + 8 * COLLAB_MESSAGE_MAX_BYTES,
  /** The same where a whole document is asked for once more. */
  unsentForMore: COLLAB_MESSAGE_MAX_BYTES,
  /**
   * How often a minute the whole document may be asked for or offered. A browser does each once for a connection,
   * and again when the right to edit is back.
   */
  syncs: 20,
  /** Of all connections of one guest. */
  guestSyncs: 60,
  heartbeatMs: COLLAB_HEARTBEAT_MS,
};

type Context = { peer: Peer };

type StoreStatus = StoreLiveResult["status"] | StoreBoardStatus;

const CLOSE_AFTER: Record<
  Exclude<StoreStatus, "stored" | "incomplete">,
  CollabClose
> = {
  forbidden: COLLAB_CLOSE.forbidden,
  archived: COLLAB_CLOSE.archived,
  locked: COLLAB_CLOSE.locked,
  restricted: COLLAB_CLOSE.restricted,
  view_only: COLLAB_CLOSE.forbidden,
  ended: COLLAB_CLOSE.guestEnded,
  not_found: COLLAB_CLOSE.notFound,
  outdated_generation: COLLAB_CLOSE.generation,
  invalid_change: COLLAB_CLOSE.invalidChange,
  page_too_large: COLLAB_CLOSE.pageTooLarge,
  board_too_large: COLLAB_CLOSE.boardTooLarge,
  unknown_target: COLLAB_CLOSE.unknownTarget,
  unknown_file: COLLAB_CLOSE.unknownFile,
};
/** What is not the fault of a single change. */
const OF_ALL_CHANGES: ReadonlySet<StoreStatus> = new Set([
  "forbidden",
  "archived",
  "locked",
  "restricted",
  "view_only",
  "ended",
  "not_found",
  "outdated_generation",
]);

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
  /** Tells that a board has this revision now, in the document of this generation. */
  boardChanged: (boardId: string, revision: number, generation: number) => void;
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
  const strangers = { members: new Set<Peer>(), guests: new Set<Peer>() };
  const strangersLike = ({ address }: Peer) =>
    "guestLink" in address ? strangers.guests : strangers.members;
  /** By the name of the document. */
  const documents = new Map<string, OpenDocument<StoreStatus>>();

  /** Who else is let in to a document. */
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

  /** Null when the reader does not see it. */
  async function open(
    document: Document,
    address: Address,
    reader: Reader,
  ): Promise<OpenDocument<StoreStatus> | null> {
    const onApplied = (after: number, upTo: number) =>
      void reportAgents(address, after, upTo);
    if (address.kind !== "board") {
      if ("guestSession" in reader) return null;
      const { read } = DOCUMENTS[address.kind];
      const content = await read(reader, address.id);
      return content && new OpenPage(document, address, content, onApplied);
    }
    const content =
      "guestSession" in reader
        ? await readGuestBoard(reader.guestSession)
        : await readLiveBoard(reader, address.id);
    if (!content) return null;
    const board: OpenBoard = new OpenBoard(
      document,
      address,
      content,
      onApplied,
      () => leaveBehind(board),
      await readGuestClients(address.id),
    );
    return board;
  }

  /**
   * Ends everything that has the document, of which nothing can be stored any more. Whoever comes
   * now gets the one that has taken its place.
   */
  function leaveBehind({ document, address }: OpenBoard) {
    if (documents.get(address.name)?.document !== document) return;
    documents.delete(address.name);
    hocuspocus.documents.delete(address.name);
    for (const peer of othersOn(address)) peer.end(COLLAB_CLOSE.generation);
    document.destroy();
  }

  /** Tells which document it gets. One that has another must not get anything of it. */
  function agreeOn(peer: Peer, { generation }: OpenBoard) {
    if (peer.hasGeneration) return;
    if (peer.generation !== null && peer.generation !== generation) {
      end(peer, COLLAB_CLOSE.generation);
    }
    tell(peer, { type: "generation", generation });
    peer.hasGeneration = true;
  }

  const hocuspocus = new Hocuspocus<Context>({
    quiet: true,
    // What a message changes is handed out by itself, see OpenDocument.
    flushDelay: false,
    // For who answers the pings of the WebSocket, but not those of the protocol.
    timeout: 2 * limits.heartbeatMs,

    async onAuthenticate({ token, request, connectionConfig, context }) {
      const { peer } = context;
      const known = readToken(peer.address, token);
      if (!known) return end(peer, COLLAB_CLOSE.format);
      peer.generation = known.generation;
      const admitted = await admit(request.headers, peer.address).catch(
        (error) => {
          log("error", "collab sign-in failed", errorFields(error));
          return COLLAB_CLOSE.later;
        },
      );
      if ("code" in admitted) end(peer, admitted);
      if (peer.isEnded) throw COLLAB_CLOSE.later;
      const { account, guest, canEdit } = admitted;
      const isFull = guest
        ? isFullFor(guest, watch.guests())
        : watch.countMembers() >= limits.connections ||
          watch.countMembers(peer.address) >= limits.connectionsPerPage;
      if (isFull) {
        log("warn", "collab full", {
          count: watch.countMembers(),
          guests: watch.guests().length,
        });
        end(peer, COLLAB_CLOSE.full);
      }
      strangersLike(peer).delete(peer);
      peer.account = account;
      peer.guest = guest;
      peer.workspaceId = guest?.workspaceId;
      peer.canEdit = canEdit;
      peer.limitMessage(COLLAB_MESSAGE_MAX_BYTES);
      watch.add(peer);
      joinPage(peer, othersOn(peer.address, peer));
      connectionConfig.readOnly = !canEdit;
    },

    async onLoadDocument({ document, documentName, context: { peer } }) {
      const { address } = peer;
      const opened = await open(document, address, peer.reader).catch(
        (error) => {
          log("error", "document not opened", {
            ...idField(address),
            ...errorFields(error),
          });
          return null;
        },
      );
      if (!opened) {
        // Others wait for the same document. An empty one must not stay in its place.
        for (const it of othersOn(address)) it.end(COLLAB_CLOSE.later);
        throw COLLAB_CLOSE.later;
      }
      documents.set(documentName, opened);
      document.on("destroy", () => {
        if (documents.get(documentName) === opened) {
          documents.delete(documentName);
        }
      });
    },

    async connected({ connection }) {
      // What was stored between reading the document and now was told to nobody.
      void catchUp(documents.get(connection.document.name));
    },

    async beforeHandleMessage({ document, context: { peer } }) {
      const opened = documents.get(document.name);
      if (opened?.document !== document) end(peer, COLLAB_CLOSE.later);
      if (opened instanceof OpenBoard) agreeOn(peer, opened);
      if (!(await peer.mayGoOn())) throw COLLAB_CLOSE.later;
    },

    async afterHandleMessage({ context }) {
      context.peer.done();
    },

    async beforeSync({ connection, context: { peer }, document, type }) {
      if (type !== messageYjsUpdate && !maySync(peer, type)) {
        end(peer, COLLAB_CLOSE.later);
      }
      if (type === messageYjsSyncStep1) return;
      // Asked by Hocuspocus right after this. Read only it applies nothing of the message and answers
      // that it is not saved. Otherwise it finds everything applied and confirms that.
      connection.readOnly = true;
      const { incomplete } = peer;
      if (
        !peer.isStored &&
        !(await store(peer, documents.get(document.name)!))
      ) {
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
      const { peer } = context!;
      const opened = documents.get(document.name);
      const board = opened instanceof OpenBoard ? opened : null;
      const [id] = states.keys();
      if (id !== undefined && board?.isOfAnother(id, peer.person)) {
        // What this browser draws would be lost. In a new document it has another client ID.
        end(peer, COLLAB_CLOSE.generation);
      }
      filterPresence(
        peer,
        document.getClients(origin.connection),
        document,
        states,
        removedClients,
        (it) => board?.take(it, peer.person, !!peer.guest) ?? true,
      );
    },

    async onDisconnect({ context }) {
      // Without its document the connection is of no use, whoever gave up on it.
      context.peer.end(COLLAB_CLOSE.later);
    },
  });

  const syncedBy = memoryLimit();
  /** Whether it may ask for the whole document, or offer all it has, once more. */
  function maySync({ key, guest, unsent }: Peer, type: number): boolean {
    if (type === messageYjsSyncStep1 && unsent > limits.unsentForMore) {
      return false;
    }
    return (
      syncedBy(key, limits.syncs) === 0 &&
      (!guest || syncedBy(guest.id, limits.guestSyncs) === 0)
    );
  }

  /**
   * Stores the change that is handled now, and with it what the same browser has sent meanwhile.
   * False when it is not stored, but the connection goes on.
   */
  async function store(
    peer: Peer,
    opened: OpenDocument<StoreStatus>,
  ): Promise<boolean> {
    let hasAsked = false;
    for (;;) {
      if (!(await peer.mayGoOn())) throw COLLAB_CLOSE.later;
      if (!peer.canEdit) return false;
      let bundle: Waiting[] = [];
      const status = await opened
        .store(peer.reader, peer.key, () => {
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
      const mayStillRead =
        status === "archived" ||
        status === "locked" ||
        status === "restricted" ||
        status === "view_only" ||
        // In the trash.
        (status === "not_found" && peer.address.kind === "task");
      if (mayStillRead && !hasAsked) {
        // The rights decide what becomes of the connection.
        hasAsked = true;
        watch.changed(peer.who);
        continue;
      }
      if (bundle.length > 1 && !OF_ALL_CHANGES.has(status)) {
        // What is wrong with one of them must not concern the others, so each is tried by itself.
        for (const waiting of bundle) waiting.isAlone = true;
        continue;
      }
      if (status !== "incomplete") {
        log("warn", "change refused", { ...idField(peer.address), status });
        if (peer.guest && status === "invalid_change") {
          await refuse(peer, peer.guest);
        }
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

  /** No browser of the app sends that, so a guest may not try it for long. */
  async function refuse(peer: Peer, { session }: Guest) {
    const isOver = await refuseGuest(session).catch((error) => {
      log("error", "guest not refused", errorFields(error));
      return false;
    });
    if (!isOver) return;
    watch.changed(peer.who);
    end(peer, COLLAB_CLOSE.guestEnded);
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
        const address = readAddress(url);
        if (!address) return new Response(null, { status: 404 });
        const { key, capacity } =
          "guestLink" in address
            ? guestConnectLimit(headers)
            : sessionOrAddressLimit(headers);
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
          limits.unsent,
        );
        peer.limitMessage(COLLAB_SIGN_IN_MAX_BYTES);
        const client = hocuspocus.handleConnection(peer, request, { peer });
        connections.set(socket, { peer, client });
        setTimeout(() => {
          if (!peer.isLetIn) peer.end(COLLAB_CLOSE.later);
        }, limits.signInMs).unref();
        strangersLike(peer).add(peer);
        if (strangers.members.size > limits.strangers) {
          dropStranger(strangers.members);
        }
        if (strangers.guests.size > limits.strangeGuests) {
          dropStranger(strangers.guests);
        }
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
            peer.account
              ? limits.queue
              : peer.guest
                ? limits.guestQueue
                : limits.signInQueue,
          )
        ) {
          return peer.end(COLLAB_CLOSE.later);
        }
        client.handleMessage(data);
      },
      close(socket, { code = 1005, reason = "" }) {
        const { peer, client } = connections.get(socket)!;
        strangersLike(peer).delete(peer);
        // Of somebody who was let in, what has arrived is still stored. onDisconnect comes after that.
        if (!peer.isLetIn) peer.end(COLLAB_CLOSE.later);
        client.handleClose({ code, reason });
      },
    },
  });

  /**
   * The oldest that has not even asked to be let in, so nobody can take all places for long. Who has
   * asked gets an answer soon and leaves the place then.
   */
  function dropStranger(among: Set<Peer>) {
    for (const peer of among) {
      if (peer.hasAsked && !peer.isEnded) continue;
      among.delete(peer);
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

  async function catchUp(opened: OpenDocument | undefined, revision?: number) {
    try {
      await opened?.catchUp(revision);
    } catch (error) {
      // Tried again with the next change, the next connection to the database or the next round.
      log("error", "changes not read", errorFields(error));
    }
  }

  return {
    server,
    pageChanged: (pageId, revision) =>
      void catchUp(documents.get(pageId), revision),
    taskChanged: (taskId, revision) =>
      void catchUp(documents.get(collabTaskName(taskId)), revision),
    boardChanged(boardId, revision, generation) {
      const opened = documents.get(collabBoardName(boardId));
      if (!(opened instanceof OpenBoard)) return;
      // The document is written anew without a new revision.
      const isSame = opened.generation === generation;
      void catchUp(opened, isSame ? revision : undefined);
    },
    catchUp: () => {
      for (const opened of documents.values()) void catchUp(opened);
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
      await Promise.all([...documents.values()].map((it) => it.settled()));
      watch.stop();
    },
  };
}

type Admitted = Pick<Peer, "account" | "guest" | "canEdit">;

/** An address for guests never lets an account in, nor another address a guest. */
async function admit(
  headers: Headers,
  address: Address,
): Promise<Admitted | CollabClose> {
  if ("guestLink" in address) return admitGuest(headers, address);
  const { kind, id } = address;
  const session = await getSessionFor(headers);
  if (!session) return COLLAB_CLOSE.unauthenticated;
  const actor = accountActor(session.user.id);
  const access = await DOCUMENTS[kind].checkAccess(actor, id);
  if (access === null) return COLLAB_CLOSE.notFound;
  if (access === "newer_format") return COLLAB_CLOSE.pageFormat;
  return {
    account: { actor, sessionId: session.session.id, name: session.user.name },
    canEdit: access === "edit",
  };
}
