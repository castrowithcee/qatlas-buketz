/** Who else has a page open, as far as this browser may know it. None of it is part of the page. */

import type { Awareness } from "y-protocols/awareness";
import {
  COLLAB_COLORS,
  type CollabMessage,
  type CollabPresence,
} from "@/lib/pages/collab-protocol";

export type Person = {
  clientId: number;
  /** Without the right to the history "Person" and a number, which stays with the connection. */
  name: string;
  /** A CSS value. */
  color: string;
  cursor: CollabPresence["cursor"];
};

export type AgentChange = Extract<CollabMessage, { type: "agent" }>;

export type Presence = ReturnType<typeof createPresence<AgentChange>>;

export function createPresence<Change extends { type: "agent" } = AgentChange>(
  awareness: Awareness,
) {
  let names = new Map<string, string>();
  const numbers = new Map<string, number>();
  /** Stays the same one while only cursors move. */
  let people: Person[] = [];
  let shown = "";
  const listeners = new Set<() => void>();
  const agentListeners = new Set<(change: Change) => void>();

  function others(): Person[] {
    const result: Person[] = [];
    awareness.getStates().forEach((state, clientId) => {
      const { user, cursor } = state as Partial<CollabPresence>;
      if (clientId === awareness.clientID || !user?.key) return;
      let number = numbers.get(user.key);
      if (!number) numbers.set(user.key, (number = numbers.size + 1));
      const known = (COLLAB_COLORS as readonly string[]).includes(user.color);
      result.push({
        clientId,
        name: names.get(user.key) ?? `Person ${number}`,
        color: `var(--ink-${known ? user.color : "gray"})`,
        cursor: cursor ?? null,
      });
    });
    return result;
  }

  function update() {
    const next = others();
    const now = JSON.stringify(
      next.map(({ clientId, name, color }) => [clientId, name, color]),
    );
    if (now === shown) return;
    shown = now;
    people = next;
    listeners.forEach((listener) => listener());
  }
  awareness.on("change", update);

  return {
    awareness,
    others,
    getPeople: () => people,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    onAgent(listener: (change: Change) => void) {
      agentListeners.add(listener);
      return () => void agentListeners.delete(listener);
    },
    /** A stateless message of the service. */
    receive(payload: string) {
      const message = JSON.parse(payload) as
        Change | Extract<CollabMessage, { type: "names" }>;
      if (message.type === "agent") {
        agentListeners.forEach((listener) => listener(message));
      } else if (message.type === "names") {
        if (message.replace) names = new Map();
        for (const [key, name] of Object.entries(message.names)) {
          names.set(key, name);
        }
        update();
      }
    },
    /** A new connection may see less. */
    forgetNames() {
      names = new Map();
      update();
    },
    /** The service does not take over the state a connection starts with, only what is set then. */
    announce() {
      awareness.setLocalState({ ...awareness.getLocalState() });
    },
  };
}
