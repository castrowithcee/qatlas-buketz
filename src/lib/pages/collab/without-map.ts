/** Updates without what a shared map holds, as if nobody had ever written to it. */

import * as encoding from "lib0/encoding";
import * as Y from "yjs";

type Range = { clock: number; len: number };
/** By client, in the order of their clocks. */
export type Places = Map<number, Range[]>;

/** Where the entries of the map are in the document, with those that were replaced. */
export function placesOf(map: Y.Map<unknown>): Places {
  const places: Places = new Map();
  for (const last of map._map.values()) {
    for (let item: Y.Item | null = last; item; item = item.left) {
      const { client, clock } = item.id;
      const own = places.get(client) ?? [];
      places.set(client, [...own, { clock, len: item.length }]);
    }
  }
  for (const own of places.values()) own.sort((a, b) => a.clock - b.clock);
  return places;
}

/**
 * Yjs has no function for this, so the result is written as Y.encodeStateAsUpdate does it. Nothing may come after one
 * of the places from the same client: whoever has not got what is there could never apply it.
 */
export function withoutPlaces(update: Uint8Array, places: Places): Uint8Array {
  const { structs, ds } = Y.decodeUpdate(update);
  const encoder = new Y.UpdateEncoderV1();
  const { restEncoder: rest } = encoder;

  const isLeftOut = ({ client, clock }: Y.ID) =>
    places
      .get(client)
      ?.some((it) => clock >= it.clock && clock < it.clock + it.len) ?? false;
  const kept = Map.groupBy(
    structs.filter(({ id }) => !isLeftOut(id)),
    ({ id }) => id.client,
  );
  encoding.writeVarUint(rest, kept.size);
  for (const [client, own] of kept) {
    encoding.writeVarUint(rest, own.length);
    encoder.writeClient(client);
    encoding.writeVarUint(rest, own[0]!.id.clock);
    for (const struct of own) struct.write(encoder, 0);
  }

  const deleted = [...ds.clients]
    .map(([client, ranges]) => {
      const own = places.get(client) ?? [];
      return { client, ranges: ranges.flatMap((it) => cut(it, own)) };
    })
    .filter(({ ranges }) => ranges.length > 0);
  encoding.writeVarUint(rest, deleted.length);
  for (const { client, ranges } of deleted) {
    encoder.resetDsCurVal();
    encoding.writeVarUint(rest, client);
    encoding.writeVarUint(rest, ranges.length);
    for (const { clock, len } of ranges) {
      encoder.writeDsClock(clock);
      encoder.writeDsLen(len);
    }
  }
  return encoder.toUint8Array();
}

/** What is left of a range. */
function cut({ clock, len }: Range, places: Range[]): Range[] {
  const parts: Range[] = [];
  const end = clock + len;
  let from = clock;
  for (const place of places) {
    const until = place.clock + place.len;
    if (until <= from || place.clock >= end) continue;
    if (place.clock > from)
      parts.push({ clock: from, len: place.clock - from });
    from = until;
  }
  if (from < end) parts.push({ clock: from, len: end - from });
  return parts;
}
