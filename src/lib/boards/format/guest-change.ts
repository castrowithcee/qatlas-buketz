import * as Y from "yjs";
import { GUEST_LIMITS } from "../guest-rules";

/**
 * Reads changes of a guest without applying them, which can take Yjs long. Everything new has to come under client IDs
 * of the guest: under one of somebody else it would take the place of what that one draws next.
 */
export function readGuestChange(
  { store }: Y.Doc,
  changes: readonly Uint8Array[],
  mayUse: (client: number) => boolean,
):
  | { status: "ok"; clients: number[] }
  | { status: "incomplete" | "invalid_change" } {
  /** How far each client ID comes with the changes read so far. */
  const reached = new Map<number, number>();
  const endOf = (client: number) =>
    reached.get(client) ?? Y.getState(store, client);
  let count = 0;
  let isIncomplete = false;
  for (const change of changes) {
    const { structs, ds } = Y.decodeUpdate(change);
    count += structs.length;
    if (count > GUEST_LIMITS.changeEntries) return { status: "invalid_change" };
    for (const struct of structs) {
      const { client, clock } = struct.id;
      const end = clock + struct.length;
      // Yjs drops what is there already.
      if (struct instanceof Y.Skip || end <= endOf(client)) continue;
      if (!mayUse(client)) return { status: "invalid_change" };
      if (clock > endOf(client)) isIncomplete = true;
      reached.set(client, end);
    }
    for (const [client, ranges] of ds.clients) {
      let end = 0;
      for (const { clock, len } of ranges) {
        // Yjs writes them in order. Going over the same entries again and again takes long.
        if (clock < end) return { status: "invalid_change" };
        end = clock + len;
      }
      if (end > endOf(client)) isIncomplete = true;
    }
  }
  return isIncomplete
    ? { status: "incomplete" }
    : { status: "ok", clients: [...reached.keys()] };
}
