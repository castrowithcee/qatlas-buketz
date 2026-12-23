/** What the browser and the service `collab` agree on for an open page. Without imports, both load it. */

/** One connection is for one page. The document inside of it is named by the same ID. */
export const collabPath = (pageId: string) => `/collab/${pageId}`;

/** In bytes. A larger message ends the connection with code 1009. */
export const COLLAB_MESSAGE_MAX_BYTES = 1_000_000;

/** Why the service ends a connection. The browser comes back by itself only after the first two. */
export const COLLAB_CLOSE = {
  restart: { code: 1012, reason: "restart" },
  /** Something failed here, such as storing a change. Nothing that came after it is confirmed. */
  later: { code: 1013, reason: "later" },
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
