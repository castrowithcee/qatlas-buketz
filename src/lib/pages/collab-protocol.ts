/**
 * What the browser and the service `collab` agree on for an open page, description of a task or board.
 * Without imports, both load it.
 */

/** One connection is for one page. The document inside of it is named by the same ID. */
export const collabPath = (pageId: string) => `/collab/${pageId}`;

/**
 * The same for the description of a task. Its blocks are those of the smaller schema, in the same
 * format and the same place of the document. When the task goes to the trash, the connection only
 * reads until the task is back. What was not confirmed by then is not asked for again.
 */
export const collabTaskPath = (taskId: string) => `/collab/tasks/${taskId}`;
/** Of the document inside of it. */
export const collabTaskName = (taskId: string) => `tasks/${taskId}`;

/** The same for a board. */
export const collabBoardPath = (boardId: string) => `/collab/boards/${boardId}`;
/** Of the document inside of it. */
export const collabBoardName = (boardId: string) => `boards/${boardId}`;

/**
 * The same for a guest who came through this link. Only the cookie of the guest counts here, never a
 * session of the app, and it counts nowhere else.
 */
export const collabGuestPath = (boardId: string, linkId: string) =>
  `${collabBoardPath(boardId)}/gast/${linkId}`;

/**
 * What a browser signs in to a board with: the format it knows and, unless its document is still
 * empty, the generation of that. The service tells the generation in front of the content. When the
 * board has another one, or gets it, the connection ends with `generation`: nothing of the document
 * may be sent again, what is not confirmed has to be made anew in an empty one.
 */
export const collabBoardToken = (format: number, generation?: number | null) =>
  generation == null ? String(format) : `${format}:${generation}`;

/** In bytes. A larger message ends the connection with code 1009. */
export const COLLAB_MESSAGE_MAX_BYTES = 1_000_000;

/**
 * In bytes, for everything sent before the answer to the sign-in. A larger message ends the
 * connection with code 1009, too much in total with `later`.
 */
export const COLLAB_SIGN_IN_MAX_BYTES = 128_000;

/** How often the service sends a sign of life. */
export const COLLAB_HEARTBEAT_MS = 30_000;
/**
 * For `messageReconnectTimeout` of the provider, which otherwise takes the connection for dead after
 * 30 seconds of silence. Two signs of life may get lost.
 */
export const COLLAB_SILENCE_MS = 75_000;

/**
 * Why the service ends a connection. The browser comes back by itself only after the first two.
 * Without ending it, the service repeats the answer to the sign-in when the right to edit is gone or
 * back: the provider emits `authenticated` with the scope `readonly` or `read-write` once more.
 */
export const COLLAB_CLOSE = {
  restart: { code: 1012, reason: "restart" },
  /** Something failed here, such as storing a change. Nothing that came after it is confirmed. */
  later: { code: 1013, reason: "later" },
  /** This page or the service has as many connections as it takes. The page is read without one. */
  full: { code: 4429, reason: "full" },
  unauthenticated: { code: 4401, reason: "unauthenticated" },
  /**
   * For guests of a board, whatever the reason: the link or the session is over, rests or never was.
   * Nothing of the board may stay with the guest.
   */
  guestEnded: { code: 4411, reason: "ended" },
  /** The right to edit is gone. A new connection only reads. */
  forbidden: { code: 4403, reason: "forbidden" },
  /** The place of the board is only read since. A new connection only reads. */
  archived: { code: 4403, reason: "archived" },
  /** The page is protected against changes. A new connection only reads. */
  locked: { code: 4403, reason: "locked" },
  /** Only others may change the page. A new connection only reads. */
  restricted: { code: 4403, reason: "restricted" },
  notFound: { code: 4404, reason: "not_found" },
  /** The browser has an older or newer format of the blocks and has to load the app again. */
  format: { code: 4406, reason: "format" },
  /** The page is stored in a format newer than this app. It can be read, but not opened here. */
  pageFormat: { code: 4409, reason: "page_format" },
  /** The board is in another document than the one of the browser. See collabBoardToken. */
  generation: { code: 4410, reason: "generation" },
  /** The change is not stored and never will be. The browser must not send its document again. */
  invalidChange: { code: 4422, reason: "invalid_change" },
  pageTooLarge: { code: 4422, reason: "page_too_large" },
  boardTooLarge: { code: 4422, reason: "board_too_large" },
  /** The change points to an object that the author does not see. */
  unknownTarget: { code: 4422, reason: "unknown_target" },
  /** The change names a file that the author does not see or that lies elsewhere. */
  unknownFile: { code: 4422, reason: "unknown_file" },
} as const;
export type CollabClose = (typeof COLLAB_CLOSE)[keyof typeof COLLAB_CLOSE];

/**
 * Presence is the Yjs awareness of the provider. A browser only says where its cursor is. The
 * service writes the rest and drops everything else a browser sends.
 */
export type CollabPresence = {
  /**
   * `key` is random for each connection, `color` one of COLLAB_COLORS. The name of a guest never
   * stands without saying that it is one: it proves nothing.
   */
  user: { key: string; color: string; kind: "account" | "guest" };
  /** Yjs relative positions in the fragment of the page. Only of who may edit. */
  cursor: { anchor: unknown; head: unknown } | null;
};

/** On a board. Both only of who may edit. */
export type CollabBoardPresence = Pick<CollabPresence, "user"> & {
  /** In the coordinates of the board. */
  pointer: { x: number; y: number } | null;
  /** IDs of elements, at most COLLAB_SELECTION_MAX. */
  selection: string[];
};
/** The rest is left out. A message of that many IDs is still taken. */
export const COLLAB_SELECTION_MAX = 100;

/** Names of the text colours of pages (`--ink-*`), readable in both themes. */
export const COLLAB_COLORS = [
  "blue",
  "orange",
  "green",
  "purple",
  "pink",
  "brown",
  "red",
  "yellow",
] as const;

/** In bytes, for a message about the own presence. A larger one is ignored. */
export const COLLAB_PRESENCE_MAX_BYTES = 8_000;
/** How many of those a connection may send within a second. The rest is ignored. */
export const COLLAB_PRESENCE_PER_SECOND = 40;

/** That of a page, see PAGE_PROTECTIONS. */
export type CollabProtection = "none" | "locked" | "restricted";

/** What the service tells a browser, as the payload of a stateless message in JSON. */
export type CollabMessage =
  /**
   * Names of others by their key, only for who may see the history and for guests. With `replace`
   * whatever was known before is to be forgotten.
   */
  | { type: "names"; replace: boolean; names: Record<string, string> }
  /**
   * An agent has changed these blocks, which are in the document by now. `by` is null for who may
   * not see the history, and `name`, the person the agent acts for, for a deleted account.
   */
  | {
      type: "agent";
      blocks: string[];
      by: { tokenName: string; name: string | null } | null;
    }
  /**
   * How the page is protected against changes, whenever that differs from what the browser knows, `none`
   * at first. The answer whether there is a right to edit always follows once more. It tells a right that is
   * gone from a page that is locked, which leaves everybody with reading, or restricted, which leaves those
   * with it who are not on its list. Whoever is on it and still only reads is told `locked` where both hold. The answer to the sign-in may come
   * before it, the page never does.
   */
  | { type: "protection"; protection: CollabProtection };

/** The same for a board. */
export type CollabBoardMessage =
  | Extract<CollabMessage, { type: "names" }>
  | (Omit<Extract<CollabMessage, { type: "agent" }>, "blocks"> & {
      elements: string[];
    })
  /** Of the document that follows, once for each connection. */
  | { type: "generation"; generation: number };
