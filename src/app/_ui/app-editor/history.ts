import type { AppDocument } from "@/lib/apps/format";

/** The document that is being edited, with the way back. It knows nothing of the server. */

/** A document that was shown before or after another one. */
type Step = {
  document: AppDocument;
  /** Somebody else made what lies between the two. */
  isForeign?: true;
};
export type History = {
  document: AppDocument;
  /** The last one is what undo leads to. */
  past: readonly Step[];
  /** The last one is what redo leads to. */
  future: readonly Step[];
  /** The step that is still going on, and the document before it. */
  gesture: { id: string; before: AppDocument } | null;
};

export type HistoryAction =
  | {
      type: "edit";
      change: (document: AppDocument) => AppDocument;
      /**
       * Movements and inputs with the same id one after the other are one step. Each change is then made to the
       * document before the first of them.
       */
      gesture?: string;
    }
  | { type: "undo" }
  | { type: "redo" }
  /** Shows what somebody else stored in place of the own document. */
  | { type: "take"; document: AppDocument }
  /** Goes on with the own one instead, with the other one as what undo leads to. */
  | { type: "keep"; over: AppDocument };

const MAX_STEPS = 100;

export const startHistory = (document: AppDocument): History => ({
  document,
  past: [],
  future: [],
  gesture: null,
});

const passed = (past: readonly Step[], step: Step) =>
  [...past, step].slice(-MAX_STEPS);

export function editHistory(state: History, action: HistoryAction): History {
  const { document, past, future, gesture } = state;
  switch (action.type) {
    case "edit": {
      const goesOn =
        action.gesture !== undefined && gesture?.id === action.gesture;
      const before = goesOn ? gesture.before : document;
      const next = action.change(before);
      if (next === document) return state;
      const earlier = goesOn ? past.slice(0, -1) : past;
      // It has led back to where it began.
      if (next === before) {
        return { document: before, past: earlier, future: [], gesture: null };
      }
      return {
        document: next,
        past: passed(earlier, { document: before }),
        future: [],
        gesture: action.gesture ? { id: action.gesture, before } : null,
      };
    }
    case "undo": {
      const step = past.at(-1);
      if (!step) return state;
      return {
        document: step.document,
        past: past.slice(0, -1),
        future: [...future, { ...step, document }],
        gesture: null,
      };
    }
    case "redo": {
      const step = future.at(-1);
      if (!step) return state;
      return {
        document: step.document,
        past: passed(past, { ...step, document }),
        future: future.slice(0, -1),
        gesture: null,
      };
    }
    case "take":
      return {
        document: action.document,
        past: passed(past, { document, isForeign: true }),
        future: [],
        gesture: null,
      };
    case "keep":
      return {
        document,
        past: passed(past, { document: action.over }),
        future: [],
        gesture: null,
      };
  }
}
