import { randomBytes } from "node:crypto";
import { OutgoingMessage, type Document } from "@hocuspocus/server";
import type { LiveBoardAgentChange } from "@/lib/boards";
import { isElementId, MAX_COORDINATE } from "@/lib/boards/format";
import type { LiveAgentChange } from "@/lib/pages";
import {
  COLLAB_COLORS,
  COLLAB_SELECTION_MAX,
  type CollabBoardMessage,
  type CollabBoardPresence,
  type CollabMessage,
  type CollabPresence,
  type CollabProtection,
} from "@/lib/pages/collab-protocol";
import { FRAGMENT } from "@/lib/pages/collab/state";
import type { Peer } from "./peer";

/**
 * Who is on a page, description or board. What everybody gets to know goes through the awareness of the
 * document, names and agents go to each connection by itself, according to what it may see.
 */

export function joinPage(peer: Peer, others: Peer[]): void {
  const used = (color: string) =>
    others.filter((other) => other.color === color).length;
  peer.key = randomBytes(9).toString("base64url");
  peer.color = COLLAB_COLORS.reduce((best, color) =>
    used(color) < used(best) ? color : best,
  );
  for (const other of others) {
    if (!other.seesNames) continue;
    // Queued now it would go out even if the right turns out to be gone.
    if (other.isHeld) other.hasStaleNames = true;
    else tell(other, names(false, [peer]));
  }
}

/** Call it whenever it was just found out what a connection may see. */
export function shareNames(peer: Peer, others: Peer[]): void {
  if (peer.seesNames) {
    if (peer.hasNames && !peer.hasStaleNames) return;
    tell(peer, names(true, others));
    peer.hasNames = true;
    peer.hasStaleNames = false;
  } else if (peer.hasNames) {
    tell(peer, names(true, []));
    peer.hasNames = false;
  }
}

/** A browser starts with `none`. Returns whether it was told something. */
export function tellProtection(
  peer: Peer,
  protection: CollabProtection,
): boolean {
  if (peer.protection === protection) return false;
  peer.protection = protection;
  tell(peer, { type: "protection", protection });
  return true;
}

export function tellAgentChanges(
  peers: Peer[],
  changes: (LiveAgentChange | LiveBoardAgentChange)[],
): void {
  for (const peer of peers) {
    for (const { tokenName, accountName, ...where } of changes) {
      // Held, a connection is about to learn that it may see less.
      const by =
        peer.canSeeHistory && !peer.isHeld
          ? { tokenName, name: accountName }
          : null;
      tell(peer, { type: "agent", ...where, by });
    }
  }
}

const names = (replace: boolean, of: Peer[]): CollabMessage => ({
  type: "names",
  replace,
  names: Object.fromEntries(
    of.map((it) => [it.key, (it.account ?? it.guest)!.name]),
  ),
});

export function tell(
  peer: Peer,
  message: CollabMessage | CollabBoardMessage,
): void {
  peer.send(
    new OutgoingMessage(peer.address.name)
      .writeStateless(JSON.stringify(message))
      .toUint8Array(),
  );
}

/**
 * Leaves of an awareness update only what the connection may say: its own presence, under one
 * client ID, with nothing taken from it but the cursor, or on a board the pointer and the selection.
 */
export function filterPresence(
  peer: Peer,
  connectionClients: Set<number>,
  document: Document,
  states: Map<number, Record<string, unknown>>,
  removedClients: Set<number>,
  /** Whether the connection may take a client ID, also once whoever had it is gone. */
  mayTake: (id: number) => boolean = () => true,
): void {
  const { awareness } = document;
  for (const id of removedClients) {
    if (!connectionClients.has(id)) removedClients.delete(id);
  }
  const mayShare = states.size > 0 && peer.mayShare();
  for (const [id, state] of states) {
    const isFree = !awareness.getStates().has(id) || connectionClients.has(id);
    if (
      !mayShare ||
      !isFree ||
      id === awareness.clientID ||
      (peer.clientId === undefined && !mayTake(id)) ||
      id !== (peer.clientId ??= id)
    ) {
      states.delete(id);
      continue;
    }
    const user: CollabPresence["user"] = {
      key: peer.key,
      color: peer.color,
      kind: peer.guest ? "guest" : "account",
    };
    const presence: CollabPresence | CollabBoardPresence =
      peer.address.kind === "board"
        ? {
            user,
            pointer: peer.canEdit ? readPointer(state.pointer) : null,
            selection: peer.canEdit ? readSelection(state.selection) : [],
          }
        : { user, cursor: peer.canEdit ? readCursor(state.cursor) : null };
    states.set(id, presence);
  }
}

function readPointer(value: unknown): CollabBoardPresence["pointer"] {
  const { x, y } = (value ?? {}) as Record<string, unknown>;
  const isPlace = (it: unknown): it is number =>
    typeof it === "number" && Math.abs(it) <= MAX_COORDINATE;
  return isPlace(x) && isPlace(y) ? { x, y } : null;
}

const readSelection = (value: unknown): string[] =>
  Array.isArray(value)
    ? value.slice(0, COLLAB_SELECTION_MAX).filter(isElementId)
    : [];

function readCursor(value: unknown): CollabPresence["cursor"] {
  const { anchor, head } = (value ?? {}) as Record<string, unknown>;
  const positions = [readPosition(anchor), readPosition(head)];
  return positions[0] && positions[1]
    ? { anchor: positions[0], head: positions[1] }
    : null;
}

/** A Yjs relative position in the fragment of the page, rebuilt from what is known of it. */
function readPosition(value: unknown) {
  if (typeof value !== "object" || value === null) return null;
  const { type, tname, item, assoc } = value as Record<string, unknown>;
  const id = (it: unknown) => {
    const { client, clock } = (it ?? {}) as Record<string, unknown>;
    return Number.isSafeInteger(client) && Number.isSafeInteger(clock)
      ? { client, clock }
      : null;
  };
  if (tname != null && tname !== FRAGMENT) return null;
  const position = {
    type: id(type),
    tname: tname ?? null,
    item: id(item),
    assoc: Number.isSafeInteger(assoc) ? assoc : 0,
  };
  return position.type || position.tname || position.item ? position : null;
}
