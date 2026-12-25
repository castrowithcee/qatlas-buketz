import * as Y from "yjs";
import { BoardDocument } from "@/lib/boards/format/document";
import type { Patch } from "@/lib/boards/format/element";
import { BOARD_FORMAT } from "@/lib/boards/format/limits";
import {
  COLLAB_CLOSE,
  collabBoardName,
  collabBoardPath,
  collabBoardToken,
  type CollabBoardMessage,
} from "@/lib/pages/collab-protocol";
import { createBlockId } from "@/lib/pages/format/ids";
import { countTogether } from "../editor/change-parts";
import {
  isFinal,
  OPEN,
  PageProvider,
  PageSocket,
  TOO_LARGE_CODE,
} from "../editor/page-provider";
import {
  readChanges,
  removeChange,
  removePageChanges,
  writeChange,
  type LocalChange,
} from "../local-changes";
import { addOpenPage } from "../open-pages";
import type { SaveState } from "../save-state";
import { createBoardPresence, type BoardPresence } from "./board-presence";
import { mergePatches, splitPatches, stillMissing } from "./patches";

/**
 * A board that is open: its document, the connection to the service, and what the service has not confirmed. That is in
 * memory and on the device until it is confirmed. The service may put the board into a new document, where nothing of
 * the old one counts any more. So each change is also kept as the fields it sets, which are set again there.
 * Of a guest nothing is ever on the device: only the tab holds it.
 */

/** Shorter interruptions are not shown. */
export const OFFLINE_AFTER_MS = 3_000;

export type BoardEnd =
  /** The board or the right to see it is gone, for a guest also the link. Nothing of it is left on the device. */
  | "gone"
  | "signed_out"
  /** Too many have it open. */
  | "full"
  /** The app has to be loaded again. */
  | "outdated"
  /** The board is stored in a format newer than this app. */
  | "newer_board";

/** Why changes made here are not stored and never will be. The board shows what is stored. */
export type BoardLoss = "read_only" | "refused" | "too_large";

export type BoardState = {
  /** The board, as soon as all of it is there. Another one when it has to be shown anew. */
  document: BoardDocument | null;
  /** Who else has the board open, over the connection that brought `document`. */
  presence: BoardPresence | null;
  /** Follows the right of the account while the board is open. */
  canEdit: boolean;
  save: SaveState;
  isOffline: boolean;
  /** No further try is made by itself. */
  end: BoardEnd | null;
  loss: BoardLoss | null;
};

export type BoardSession = {
  getState: () => BoardState;
  subscribe: (listener: () => void) => () => void;
  /** Changes the board that is shown now. The patches must have been checked. */
  edit: (patches: readonly Patch[]) => void;
  /** Called when the drawing surface has to hand over at once what it has collected. */
  onCollect: (listener: () => void) => () => void;
  retry: () => void;
  /** The loss was read. */
  dismissLoss: () => void;
  /** It turned out elsewhere that the board can no longer be seen. Nothing of it is kept. */
  forget: () => void;
  /** The board is no longer shown. What is not confirmed yet still gets sent. */
  release: () => void;
};

const ENDS = new Map<number, BoardEnd>([
  [COLLAB_CLOSE.unauthenticated.code, "signed_out"],
  [COLLAB_CLOSE.full.code, "full"],
  [COLLAB_CLOSE.format.code, "outdated"],
  [COLLAB_CLOSE.pageFormat.code, "newer_board"],
]);

/** The account that has a board open. */
export type BoardMember = {
  accountId: string;
  /** Where the board lies, so that it is forgotten together with the place. */
  placeId: string;
  /** The account that a new connection would belong to. */
  whoAmI: () => Promise<string | null>;
};

export function openBoardSession({
  boardId,
  member,
  path = collabBoardPath(boardId),
  origin = window.location.origin,
  WebSocketPolyfill,
}: {
  boardId: string;
  /** Null for a guest, whose `path` is another one. */
  member: BoardMember | null;
  /** Of the connection. */
  path?: string;
  origin?: string;
  WebSocketPolyfill?: unknown;
}): BoardSession {
  const id = createBlockId();
  const name = collabBoardName(boardId);
  const listeners = new Set<() => void>();
  const collectors = new Set<() => void>();
  let state: BoardState = {
    document: null,
    presence: null,
    canEdit: false,
    save: "confirmed",
    isOffline: false,
    end: null,
    loss: null,
  };

  /** Of the connection, which can be a newer one than the board that is shown. */
  let document: BoardDocument;
  let doc: Y.Doc;
  let generation: number | null = null;
  let socket: PageSocket | null = null;
  let provider: PageProvider | null = null;
  let presence: BoardPresence | null = null;
  let isLive = false;
  let canEdit = false;
  /** Counts the connections, so that an answer to an earlier one changes nothing. */
  let attempt = 0;
  let isReleased = false;
  let offlineTimer: ReturnType<typeof setTimeout> | undefined;

  /** What each change of `doc` made here says as fields. */
  let patchesOf = new WeakMap<Uint8Array, Patch[]>();
  let making: Patch[] = [];
  /** Made in a document that is gone, and not made in this one yet. */
  let carried: Patch[] = [];
  /** Records from before this board was opened, until this session has taken them over. */
  let found: LocalChange[] = [];
  let round = 0;
  let writing: Promise<void> | null = null;
  let isWritten = true;
  /** What was given up is gone from the device, too. */
  let cleared: Promise<void> = Promise.resolve();
  let cannotWrite = !member;

  const unconfirmed = () => provider?.unconfirmed ?? [];
  const isSaved = () =>
    unconfirmed().length === 0 && carried.length === 0 && found.length === 0;
  const collect = () => collectors.forEach((listener) => listener());

  function update(change: Partial<BoardState> = {}) {
    const next = { ...state, canEdit, ...change };
    // Of a guest nothing is on the device, which a short interruption is no reason to warn of.
    const isOnItsWay = isLive || (!member && !next.isOffline);
    next.save = isSaved()
      ? "confirmed"
      : isOnItsWay && !next.end
        ? "saving"
        : cannotWrite
          ? "failed"
          : "local";
    const isSame = (Object.keys(next) as (keyof BoardState)[]).every(
      (key) => next[key] === state[key],
    );
    if (isSame) return;
    state = next;
    listeners.forEach((listener) => listener());
  }

  /** Brings the record on the device to what is not confirmed now. One after the other, the last one counts. */
  function persist(): Promise<void> {
    if (!member) {
      if (isReleased) finish();
      return Promise.resolve();
    }
    isWritten = false;
    writing ??= write(member).then(() => {
      writing = null;
      if (!isWritten && provider) return persist();
      update();
      if (isReleased) finish();
    });
    return writing;
  }

  async function write({ accountId }: BoardMember) {
    isWritten = true;
    // Closed: what is on the device stays as it is.
    if (!provider) return;
    const changes = [...unconfirmed()];
    // Only a document that has the whole board has taken them over.
    const old = state.document === document ? found : [];
    try {
      if (changes.length > 0 || carried.length > 0) {
        const updates: Uint8Array[] = [];
        const patches: Patch[][] = [];
        for (let from = 0; from < changes.length;) {
          const part = changes.slice(
            from,
            from + countTogether(changes.slice(from)),
          );
          updates.push(Y.mergeUpdates(part));
          patches.push(mergePatches(part.flatMap((it) => patchesOf.get(it)!)));
          from += part.length;
        }
        await writeChange({
          id,
          accountId,
          pageId: name,
          updates,
          text: "",
          round: ++round,
          board: { generation, patches, carried },
        });
      } else if (round > 0) await removeChange(id);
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

  /** Makes changes in the document of the connection, small enough to be sent one by one. */
  function make(patches: readonly Patch[]) {
    for (const part of splitPatches(patches)) {
      making = part;
      document.edit(part);
    }
  }

  function edit(patches: readonly Patch[]) {
    if (!state.document || !state.canEdit) return;
    if (state.document === document) return make(patches);
    // Still the old document, whose connection is over. It only shows the change until the new one is there.
    state.document.edit(patches);
    carried = mergePatches([...carried, ...patches]);
    changed();
  }

  function close() {
    attempt++;
    isLive = false;
    clearTimeout(offlineTimer);
    offlineTimer = undefined;
    presence?.destroy();
    provider?.destroy();
    socket?.destroy();
    provider = null;
    socket = null;
    if (isReleased) {
      removeOpenPage?.();
      window.removeEventListener("beforeunload", warn);
    }
  }

  /** Of a board that is no longer shown: closes it as soon as there is nothing left to do. */
  function finish() {
    if (writing || !(state.end || isSaved())) return;
    close();
  }

  /** Forgets what is not confirmed, here and on the device. Gives whether there was something. */
  function giveUp(): boolean {
    const hasLost = !isSaved();
    close();
    found = [];
    carried = [];
    cleared = (async () => {
      await writing;
      if (member) {
        await removePageChanges(member.accountId, name).catch(() => {});
      }
    })();
    return hasLost;
  }

  /** Goes on with what is stored. */
  function startAnew(loss: BoardLoss) {
    if (giveUp()) update({ loss });
    void cleared.then(() => {
      if (!isReleased && !state.end) connect();
    });
  }

  function lose() {
    giveUp();
    canEdit = false;
    update({ document: null, presence: null, isOffline: false, end: "gone" });
    if (isReleased) finish();
    return cleared;
  }

  function ended(end: BoardEnd) {
    isLive = false;
    update({ isOffline: false, end });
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
    if (code === COLLAB_CLOSE.generation.code) {
      carried = mergePatches([
        ...carried,
        ...unconfirmed().flatMap((it) => patchesOf.get(it)!),
      ]);
      close();
      connect();
      return changed();
    }
    if (
      code === COLLAB_CLOSE.notFound.code ||
      code === COLLAB_CLOSE.guestEnded.code
    ) {
      return void lose();
    }
    if (code === COLLAB_CLOSE.forbidden.code) return startAnew("read_only");
    const end = ENDS.get(code);
    if (end) return ended(end);
    const isTooLarge =
      code === TOO_LARGE_CODE || reason === COLLAB_CLOSE.boardTooLarge.reason;
    startAnew(isTooLarge ? "too_large" : "refused");
  }

  function onScope(isReadOnly: boolean) {
    // While it still counts as allowed, or it would be dropped without a word.
    if (isReadOnly && state.document === document) collect();
    canEdit = !isReadOnly;
    if (isReadOnly && unconfirmed().length > 0) return startAnew("read_only");
    update();
  }

  /** Takes over what was made before this document was there. */
  function restore() {
    let patches = carried;
    carried = [];
    for (const { updates, board } of found) {
      const isOfThis = board?.generation === generation;
      updates.forEach((change, n) => {
        const made = board?.patches[n] ?? [];
        if (!isOfThis) return void (patches = [...patches, ...made]);
        making = made;
        Y.applyUpdate(doc, change, "restored");
        if (doc.store.pendingStructs) {
          // It builds on something that is not stored, so only its fields count.
          doc.store.pendingStructs = null;
          doc.store.pendingDs = null;
          patches = [...patches, ...made];
        }
      });
      patches = [...patches, ...(board?.carried ?? [])];
    }
    make(stillMissing(patches, document));
  }

  function onSynced() {
    isLive = true;
    clearTimeout(offlineTimer);
    offlineTimer = undefined;
    if (state.document !== document) {
      collect();
      if (!canEdit && (found.length > 0 || carried.length > 0)) {
        return startAnew("read_only");
      }
      restore();
    }
    update({ document, presence, isOffline: false });
    void persist();
  }

  function connect() {
    doc = new Y.Doc();
    document = new BoardDocument(doc);
    generation = null;
    const known = (patchesOf = new WeakMap());
    // In front of the provider, which tells of the change at once.
    doc.on("update", (update: Uint8Array) => known.set(update, making));
    const mine = ++attempt;
    const ofThis =
      <T extends unknown[]>(handle: (...args: T) => void) =>
      (...args: T) => {
        // Not while the provider is still busy with what happened.
        queueMicrotask(() => mine === attempt && handle(...args));
      };
    const own = (socket = new PageSocket(origin, path, {
      WebSocketPolyfill,
    }));
    const signedOut = ofThis(() => ended("signed_out"));
    provider = new PageProvider(own, name, doc, {
      onChanges: changed,
      token: () => collabBoardToken(BOARD_FORMAT, generation),
      // Somebody else may have signed in since. Nothing drawn here may be stored in their name.
      async mayConnect() {
        if (!member) return true;
        const account = await member.whoAmI().catch(() => undefined);
        if (account === member.accountId) return true;
        if (account === undefined) own.webSocket?.close();
        else {
          own.disconnect();
          signedOut();
        }
        return false;
      },
    });
    const others = (presence = createBoardPresence(provider.awareness!));
    provider.on("stateless", ({ payload }: { payload: string }) => {
      const message = JSON.parse(payload) as CollabBoardMessage;
      if (message.type !== "generation") others.receive(payload);
      else if (mine === attempt) generation = message.generation;
    });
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
      ofThis(({ scope }: { scope: string }) => onScope(scope === "readonly")),
    );
    provider.attach();
    offlineTimer = setTimeout(
      () => update({ isOffline: true }),
      OFFLINE_AFTER_MS,
    );
  }

  /** What is drawn right now may be nowhere but here. */
  function warn(event: BeforeUnloadEvent) {
    collect();
    if (!isSaved() && (writing || cannotWrite)) event.preventDefault();
  }
  window.addEventListener("beforeunload", warn);
  const removeOpenPage =
    member &&
    addOpenPage({
      accountId: member.accountId,
      placeId: member.placeId,
      name,
      lose,
      isOnlyHere: () => Boolean(writing || cannotWrite) && !isSaved(),
      async forget() {
        giveUp();
        update({
          document: null,
          presence: null,
          isOffline: false,
          end: "signed_out",
        });
        await cleared;
      },
    });

  async function start() {
    const mine = ++attempt;
    await cleared;
    // Without storage there is nothing from before.
    const changes = member
      ? await readChanges(member.accountId, name).catch(() => [])
      : [];
    if (mine !== attempt) return;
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
    edit,
    onCollect(listener) {
      collectors.add(listener);
      return () => void collectors.delete(listener);
    },
    retry() {
      if (!state.end) return;
      update({ end: null });
      // Nothing is lost where the document stays.
      if (state.document === document && socket) {
        if (socket.webSocket?.readyState === OPEN) socket.webSocket.close();
        else void socket.connect();
      } else {
        close();
        void start();
      }
    },
    dismissLoss: () => update({ loss: null }),
    forget: () => void lose(),
    release() {
      collect();
      isReleased = true;
      listeners.clear();
      finish();
    },
  };
}
