import * as Y from "yjs";
import {
  readChanges,
  removeChange,
  removePageChanges,
  writeChange,
  type LocalChange,
} from "../local-changes";
import { addOpenPage, offerText, type RescuedText } from "../open-pages";
import type { SaveState } from "../save-state";
import { COLLAB_CLOSE } from "@/lib/pages/collab-protocol";
import { createBlockId } from "@/lib/pages/format/ids";
import { joinChanges } from "./change-parts";
import {
  isFinal,
  PageProvider,
  PageSocket,
  TOO_LARGE_CODE,
} from "./page-provider";
import { createPresence, type Presence } from "./presence";
import { unsavedText } from "./unsaved-text";

/**
 * A page that is open for writing: its document, the connection to the service, and what the service has not
 * confirmed. What was written is in memory and on the device until it is confirmed, or offered to its author once.
 */

/** Shorter interruptions are not shown. */
export const OFFLINE_AFTER_MS = 3_000;

export type PageEnd =
  /** The right to edit is gone. */
  | "read_only"
  /** The page or the right to see it is gone. */
  | "gone"
  | "signed_out"
  /** Too many have it open. */
  | "full"
  /** The app has to be loaded again. */
  | "outdated"
  /** The page is stored in a format newer than this app. */
  | "newer_page";

export type PageState = {
  /** The page, as soon as all of it is there. Another one when it has to be shown anew. */
  doc: Y.Doc | null;
  /** Who else has the page open, over the connection that brought `doc`. */
  presence: Presence | null;
  save: SaveState;
  isOffline: boolean;
  /** No further try is made by itself. */
  end: PageEnd | null;
};

export type PageSession = {
  getState: () => PageState;
  subscribe: (listener: () => void) => () => void;
  retry: () => void;
  /** The page is no longer shown. What is not confirmed yet still gets sent. */
  release: () => void;
};

const ENDS = new Map<number, PageEnd>([
  [COLLAB_CLOSE.forbidden.code, "read_only"],
  [COLLAB_CLOSE.notFound.code, "gone"],
  [COLLAB_CLOSE.unauthenticated.code, "signed_out"],
  [COLLAB_CLOSE.full.code, "full"],
  [COLLAB_CLOSE.format.code, "outdated"],
  [COLLAB_CLOSE.pageFormat.code, "newer_page"],
]);

const lengthOf = (text: string) => text.replaceAll("\n", "").length;

/** What was on the device is a change of this browser, although nobody typed it now. */
const RESTORED = Symbol("restored");

export function openPageSession({
  accountId,
  pageId,
  placeId,
  whoAmI,
  origin = window.location.origin,
  WebSocketPolyfill,
}: {
  accountId: string;
  pageId: string;
  placeId: string;
  /** The account that a new connection would belong to. */
  whoAmI: () => Promise<string | null>;
  origin?: string;
  WebSocketPolyfill?: unknown;
}): PageSession {
  const id = createBlockId();
  const listeners = new Set<() => void>();
  let state: PageState = {
    doc: null,
    presence: null,
    save: "confirmed",
    isOffline: false,
    end: null,
  };

  let doc: Y.Doc;
  let socket: PageSocket | null = null;
  let provider: PageProvider | null = null;
  let presence: Presence | null = null;
  let isLive = false;
  /** Counts the connections, so that an answer to an earlier one changes nothing. */
  let attempt = 0;
  let isReleased = false;
  let offlineTimer: ReturnType<typeof setTimeout> | undefined;

  /** Records from before this page was opened, until this session has taken them over. */
  let found: LocalChange[] = [];
  let isReading = false;
  let round = 0;
  /** What was typed and not confirmed when it was written to the device last. */
  let text = "";
  let writing: Promise<void> | null = null;
  let isWritten = true;
  /** What was given up is gone from the device, too. */
  let cleared: Promise<void> = Promise.resolve();
  let cannotWrite = false;

  const unconfirmed = () => provider?.unconfirmed ?? [];

  function update(change: Partial<PageState> = {}) {
    const next = { ...state, ...change };
    next.save =
      unconfirmed().length === 0 && found.length === 0
        ? "confirmed"
        : isLive && !next.end
          ? "saving"
          : cannotWrite
            ? "failed"
            : "local";
    const isSame = (Object.keys(next) as (keyof PageState)[]).every(
      (key) => next[key] === state[key],
    );
    if (isSame) return;
    state = next;
    listeners.forEach((listener) => listener());
  }

  /** Brings the record on the device to what is not confirmed now. One after the other, the last one counts. */
  function persist(): Promise<void> {
    isWritten = false;
    writing ??= write().then(() => {
      writing = null;
      if (!isWritten && provider) return persist();
      update();
      if (isReleased) finish();
    });
    return writing;
  }

  async function write() {
    isWritten = true;
    // Closed: what is on the device stays as it is.
    if (!provider) return;
    const changes = [...unconfirmed()];
    // Only a document that has the whole page has taken them over.
    const old = state.doc ? found : [];
    try {
      if (changes.length > 0) {
        text = unsavedText(doc, changes);
        await writeChange({
          id,
          accountId,
          pageId,
          updates: joinChanges(changes),
          text,
          round: ++round,
        });
      } else {
        text = "";
        if (round > 0) await removeChange(id);
      }
      for (const it of old) await removeChange(it.id, it.round);
      cannotWrite = false;
    } catch {
      cannotWrite = true;
    }
    found = found.filter((it) => !old.includes(it));
  }

  function changed() {
    update();
    void persist();
  }

  function close() {
    attempt++;
    isLive = false;
    clearTimeout(offlineTimer);
    provider?.destroy();
    socket?.destroy();
    provider = null;
    socket = null;
    if (isReleased) {
      removeOpenPage();
      window.removeEventListener("beforeunload", warn);
    }
  }

  /** Of a page that is no longer shown: closes it as soon as there is nothing left to do. */
  function finish() {
    if (!writing && (state.end || unconfirmed().length === 0)) close();
  }

  /** Gives up what is not confirmed: offers its text and removes it from the device. */
  function giveUp(reason: RescuedText["reason"]) {
    const lost = [
      ...found.map((it) => it.text),
      unsavedText(doc, [...unconfirmed()]),
    ].filter(Boolean);
    close();
    found = [];
    if (lost.length > 0) offerText({ reason, text: lost.join("\n") });
    return clear();
  }

  /** Another window that still has the page open offers what it has by itself. */
  function clear(): Promise<void> {
    cleared = (async () => {
      await writing;
      await removePageChanges(accountId, pageId).catch(() => {});
    })();
    return cleared;
  }

  function ended(end: PageEnd) {
    if (end === "read_only" || end === "gone") {
      void giveUp(end);
      update({ doc: null, isOffline: false, end });
    } else {
      isLive = false;
      update({ isOffline: false, end });
    }
    if (isReleased) finish();
  }

  function onClose(code: number, reason: string) {
    isLive = false;
    if (!isFinal(code)) {
      offlineTimer ??= setTimeout(
        () => update({ isOffline: true }),
        OFFLINE_AFTER_MS,
      );
      return update();
    }
    clearTimeout(offlineTimer);
    offlineTimer = undefined;
    const end = ENDS.get(code);
    if (end) return ended(end);
    // The document holds what will never be stored, so it must not be sent again.
    const isTooLarge =
      code === TOO_LARGE_CODE || reason === COLLAB_CLOSE.pageTooLarge.reason;
    void giveUp(isTooLarge ? "too_large" : "refused").then(() => {
      if (!isReleased && !state.end) connect();
    });
    update({ doc: null });
  }

  function onSynced() {
    isLive = true;
    clearTimeout(offlineTimer);
    offlineTimer = undefined;
    const before = [...found.map((it) => it.text), text].join("");
    // Each by itself, so that each is sent by itself when they are too large together.
    for (const update of found.flatMap((it) => it.updates)) {
      Y.applyUpdate(doc, update, RESTORED);
    }
    if (doc.store.pendingStructs) {
      // It builds on something that no longer exists, so it can never be shown.
      doc.store.pendingStructs = null;
      doc.store.pendingDs = null;
      if (before) offerText({ reason: "removed", text: before });
    } else if (
      lengthOf(unsavedText(doc, [...unconfirmed()])) < lengthOf(before)
    ) {
      // Others removed the blocks it was written in.
      offerText({ reason: "removed", text: before });
    }
    update({ doc, presence, isOffline: false });
    void persist();
  }

  function connect() {
    doc = new Y.Doc();
    text = "";
    const mine = ++attempt;
    const ofThis =
      <T extends unknown[]>(handle: (...args: T) => void) =>
      (...args: T) => {
        // Not while the provider is still busy with what happened.
        queueMicrotask(() => mine === attempt && handle(...args));
      };
    const own = (socket = new PageSocket(origin, pageId, {
      WebSocketPolyfill,
    }));
    const signedOut = ofThis(() => ended("signed_out"));
    provider = new PageProvider(own, pageId, doc, {
      onChanges: changed,
      // Somebody else may have signed in since. Nothing written here may be stored in their name.
      async mayConnect() {
        const account = await whoAmI().catch(() => undefined);
        if (account === accountId) return true;
        if (account === undefined) own.webSocket?.close();
        else {
          own.disconnect();
          signedOut();
        }
        return false;
      },
    });
    const others = (presence = createPresence(provider.awareness!));
    provider.on("stateless", ({ payload }: { payload: string }) =>
      others.receive(payload),
    );
    provider.on("close", () => others.forgetNames());
    provider.on("authenticated", () => others.announce());
    provider.on(
      "close",
      ofThis(({ event }: { event: CloseEvent }) =>
        onClose(event.code, event.reason),
      ),
    );
    provider.on("synced", ofThis(onSynced));
    provider.on(
      "authenticated",
      ofThis(({ scope }: { scope: string }) => {
        if (scope === "readonly") ended("read_only");
      }),
    );
    provider.attach();
    offlineTimer = setTimeout(
      () => update({ isOffline: true }),
      OFFLINE_AFTER_MS,
    );
  }

  /** What is typed right now may be nowhere but here. */
  function warn(event: BeforeUnloadEvent) {
    if (unconfirmed().length > 0 && (writing || cannotWrite)) {
      event.preventDefault();
    }
  }
  window.addEventListener("beforeunload", warn);
  const removeOpenPage = addOpenPage({
    accountId,
    placeId,
    async lose() {
      // Not read yet, it would be removed without being offered.
      if (isReading) {
        found = await readChanges(accountId, pageId).catch(() => []);
      }
      ended("gone");
      return cleared;
    },
    async forget() {
      close();
      found = [];
      update({ doc: null, isOffline: false, end: "signed_out" });
      await clear();
    },
  });

  async function start() {
    const mine = ++attempt;
    isReading = true;
    await cleared;
    // Without storage there is nothing from before.
    const changes = await readChanges(accountId, pageId).catch(() => []);
    if (mine !== attempt) return;
    isReading = false;
    found = changes;
    update();
    connect();
  }
  void start();

  return {
    getState: () => state,
    subscribe(listener) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    retry() {
      const { end } = state;
      if (!end) return;
      update({ end: null });
      // Nothing is lost where the document stays.
      if (state.doc && socket) void socket.connect();
      else {
        close();
        void start();
      }
    },
    release() {
      isReleased = true;
      listeners.clear();
      finish();
    },
  };
}
