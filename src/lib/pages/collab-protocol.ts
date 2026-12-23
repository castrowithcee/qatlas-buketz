/**
 * What the browser and the service `collab` agree on for an open page or description of a task.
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
  /** The right to edit is gone. A new connection only reads. */
  forbidden: { code: 4403, reason: "forbidden" },
  notFound: { code: 4404, reason: "not_found" },
  /** The browser has an older or newer format of the blocks and has to load the app again. */
  format: { code: 4406, reason: "format" },
  /** The page is stored in a format newer than this app. It can be read, but not opened here. */
  pageFormat: { code: 4409, reason: "page_format" },
  /** The change is not stored and never will be. The browser must not send its document again. */
  invalidChange: { code: 4422, reason: "invalid_change" },
  pageTooLarge: { code: 4422, reason: "page_too_large" },
  /** The change points to an object that the author does not see. */
  unknownTarget: { code: 4422, reason: "unknown_target" },
} as const;
export type CollabClose = (typeof COLLAB_CLOSE)[keyof typeof COLLAB_CLOSE];

/**
 * Presence is the Yjs awareness of the provider. A browser only says where its cursor is. The
 * service writes the rest and drops everything else a browser sends.
 */
export type CollabPresence = {
  /** `key` is random for each connection, `color` one of COLLAB_COLORS. */
  user: { key: string; color: string; kind: "account" };
  /** Yjs relative positions in the fragment of the page. Only of who may edit. */
  cursor: { anchor: unknown; head: unknown } | null;
};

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

/** What the service tells a browser, as the payload of a stateless message in JSON. */
export type CollabMessage =
  /**
   * Names of others by their key, only for who may see the history. With `replace` whatever was
   * known before is to be forgotten.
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
    };
