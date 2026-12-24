import { isNamedIn } from "@/lib/pages/collab/named-in";
import { keyOf, type Target } from "@/lib/pages/collab/targets";

/** The oldest are given up first. */
const LIMIT = 200;

/**
 * What the changes of a connection took off a page and nobody has put back since, so that the same
 * connection may: undo, and cut and paste, are two changes. Only what is stored counts, never what a
 * browser says, and it ends with the connection.
 */
export class TakenOff {
  private readonly entries = new Map<
    string,
    { target: Target; connection: string }
  >();

  by(connection: string): Target[] {
    return [...this.entries.values()]
      .filter((entry) => entry.connection === connection)
      .map(({ target }) => target);
  }

  add(connection: string, targets: Target[]): void {
    for (const target of targets) {
      const key = keyOf(target);
      this.entries.delete(key);
      this.entries.set(key, { target, connection });
    }
    for (const key of this.entries.keys()) {
      if (this.entries.size <= LIMIT) return;
      this.entries.delete(key);
    }
  }

  /** What was put back is on the page or was taken off it again by somebody else. */
  forgetNamedIn(updates: Uint8Array[]): void {
    if (this.entries.size === 0) return;
    const isNamed = isNamedIn(updates);
    for (const [key, { target }] of this.entries) {
      if (isNamed(target)) this.entries.delete(key);
    }
  }
}
