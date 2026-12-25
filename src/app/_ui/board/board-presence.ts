/** Who else has a board open and where they are, as far as this browser may know it. Nothing of it is part of the board. */

import type { Awareness } from "y-protocols/awareness";
import {
  COLLAB_PRESENCE_PER_SECOND,
  COLLAB_SELECTION_MAX,
  type CollabBoardMessage,
  type CollabBoardPresence,
} from "@/lib/pages/collab-protocol";
import { actorLabel } from "@/lib/tasks/actor-label";
import { createPresence, type Person } from "../editor/presence";
import type { BoardFigure, BoardPoint } from "./board-editor";

/** An agent is never connected. For so long after it has written it counts as somebody who is there. */
export const AGENT_MS = 8_000;
/** Half of what the service takes, so that signing in and going away have room. */
const SHARE_MS = 2_000 / COLLAB_PRESENCE_PER_SECOND;

type AgentBoardChange = Extract<CollabBoardMessage, { type: "agent" }>;
type Agent = { key: string; clientId: number; name: string; ids: string[] };

export type BoardPresence = ReturnType<typeof createBoardPresence>;

export function createBoardPresence(awareness: Awareness) {
  const presence = createPresence<AgentBoardChange>(awareness);
  const agents = new Map<string, Agent>();
  const timers = new Map<string, ReturnType<typeof setTimeout>>();
  const listeners = new Set<() => void>();
  const moveListeners = new Set<() => void>();
  let people: Person[] = [];
  let shareTimer: ReturnType<typeof setTimeout> | undefined;
  let sharedAt = 0;
  let own: Omit<CollabBoardPresence, "user"> = { pointer: null, selection: [] };
  let count = 0;

  const moved = () => moveListeners.forEach((listener) => listener());
  function changed() {
    people = [
      ...presence.getPeople(),
      ...[...agents.values()].map(({ clientId, name }) => ({
        clientId,
        kind: "agent" as const,
        name,
        color: "var(--accent)",
        cursor: null,
      })),
    ];
    listeners.forEach((listener) => listener());
    moved();
  }
  presence.subscribe(changed);
  awareness.on("change", moved);
  presence.onAgent(({ elements, by }) => {
    const name = actorLabel({
      type: "agent",
      tokenName: by?.tokenName ?? null,
      account: by ? (by.name === null ? null : { name: by.name }) : undefined,
    });
    const known = agents.get(name);
    agents.set(name, {
      key: name,
      // Those of Yjs are never negative.
      clientId: known?.clientId ?? -++count,
      name,
      ids: elements,
    });
    clearTimeout(timers.get(name));
    timers.set(
      name,
      setTimeout(() => {
        agents.delete(name);
        changed();
      }, AGENT_MS),
    );
    changed();
  });

  function share() {
    shareTimer = undefined;
    sharedAt = Date.now();
    awareness.setLocalState(own);
  }

  return {
    receive: presence.receive,
    forgetNames: presence.forgetNames,
    announce: presence.announce,
    /** People and agents, for the header. The same list as long as nobody comes or goes. */
    getPeople: () => people,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    /** Where they are now, for the drawing surface. */
    getFigures(): BoardFigure[] {
      const states = awareness.getStates();
      return [
        ...presence.others().map(({ clientId, kind, name, color }) => {
          const { pointer, selection } = states.get(
            clientId,
          ) as CollabBoardPresence;
          return {
            key: String(clientId),
            kind,
            name:
              kind === "guest"
                ? actorLabel({ type: kind, tokenName: null, guestName: name })
                : name,
            color: /--ink-(\w+)/.exec(color)![1]!,
            pointer: pointer ?? null,
            selection: selection ?? [],
          };
        }),
        ...[...agents.values()].map(({ key, name, ids }) => ({
          key,
          kind: "agent" as const,
          name,
          color: "blue",
          pointer: null,
          selection: ids,
        })),
      ];
    },
    /** Called when somebody moves, comes, goes or gets a name. */
    onMove(listener: () => void) {
      moveListeners.add(listener);
      return () => void moveListeners.delete(listener);
    },
    /** Tells others where this person is. */
    setOwn(pointer: BoardPoint | null, selection: string[]) {
      own = {
        pointer: pointer && {
          x: Math.round(pointer.x),
          y: Math.round(pointer.y),
        },
        selection: selection.slice(0, COLLAB_SELECTION_MAX),
      };
      shareTimer ??= setTimeout(
        share,
        Math.max(0, sharedAt + SHARE_MS - Date.now()),
      );
    },
    destroy() {
      clearTimeout(shareTimer);
      timers.forEach(clearTimeout);
    },
  };
}
