/** Elements and random numbers for the tests of this format. */

import * as encoding from "lib0/encoding";
import * as Y from "yjs";
import { GUEST_LIMITS } from "../guest-rules";
import type { BoardElement, Fields, Patch } from "./element";

export const shape = (id: string, index: string, set: Fields = {}) =>
  ({
    id,
    type: "rectangle",
    index,
    x: 0,
    y: 0,
    width: 160,
    height: 80,
    ...set,
  }) as BoardElement;

export const text = (id: string, index: string, set: Fields = {}) =>
  shape(id, index, { type: "text", text: "Label", ...set });

export const arrow = (id: string, index: string, set: Fields = {}) =>
  shape(id, index, {
    type: "arrow",
    points: [
      [0, 0],
      [100, 40],
    ],
    startBinding: null,
    endBinding: null,
    ...set,
  });

export const bindingTo = (elementId: string) => ({
  elementId,
  focus: 0,
  gap: 5,
});

export const add = (element: BoardElement): Patch => ({
  id: element.id,
  set: element,
  whole: element,
});

/** The same numbers for the same seed. */
export function createRandom(seed: number) {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32;
  };
}

/** As many entries as a guest may send that know nothing of each other. Yjs goes through all of them for each. */
export function slowUpdate(state: Uint8Array, id: string): Uint8Array {
  const doc = new Y.Doc();
  Y.applyUpdate(doc, state);
  doc.clientID = 7;
  const before = Y.encodeStateVector(doc);
  doc.getMap<Y.Map<unknown>>("elements").get(id)!.set("x", 1);
  // One client with one entry from its first clock on, and no deletions.
  const entry = Y.encodeStateAsUpdate(doc, before).slice(4, -1);
  const encoder = encoding.createEncoder();
  const count = GUEST_LIMITS.changeEntries;
  for (const it of [1, count, 7, 0]) encoding.writeVarUint(encoder, it);
  for (let n = 0; n < count; n++) encoding.writeUint8Array(encoder, entry);
  encoding.writeVarUint(encoder, 0);
  return encoding.toUint8Array(encoder);
}
