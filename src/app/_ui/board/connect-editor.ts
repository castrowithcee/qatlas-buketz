/** Keeps the drawing surface and the shared board the same, in both directions. */

import type { BoardDocument } from "@/lib/boards/format/document";
import {
  changedFields,
  parseElement,
  type BoardElement,
  type Patch,
} from "@/lib/boards/format/element";
import { MAX_ELEMENTS } from "@/lib/boards/format/limits";
import { BoardView } from "@/lib/boards/format/view";
import type { BoardEditor } from "./board-editor";

/** Why something drawn here was not taken. */
export type Refusal =
  "too_many_elements" | "element_too_large" | "link" | "invalid";

type Checked = {
  /** What the board can take. */
  patches: Patch[];
  refused: Set<Refusal>;
  /** Elements that the surface shows in another way than the board has them now. */
  differing: Set<string>;
};

/** Checks what was done here as the service will, which ends the connection over a change it cannot take. */
export function checkEdits(
  board: Pick<BoardDocument, "get" | "size">,
  edits: readonly Patch[],
): Checked {
  const patches: Patch[] = [];
  const refused = new Set<Refusal>();
  const differing = new Set<string>();
  let count = board.size;
  for (const { id, set, whole } of edits) {
    const before = board.get(id);
    if (!set) {
      if (before) patches.push({ id, set });
      if (before) count--;
      continue;
    }
    // Somebody has deleted it. Only a whole element comes back.
    if (!before && !whole) continue;
    if (!before && count >= MAX_ELEMENTS) {
      refused.add("too_many_elements");
      differing.add(id);
      continue;
    }
    const wanted = whole ?? { ...before, ...set };
    const parsed = parseElement(wanted, () => before);
    if (!parsed.ok) {
      const isTooLarge = parsed.reason === "element_too_large";
      refused.add(isTooLarge ? "element_too_large" : "invalid");
      differing.add(id);
      continue;
    }
    const { element } = parsed;
    if ((wanted.link ?? null) !== (element.link ?? null)) {
      refused.add("link");
      differing.add(id);
    }
    if (!before) {
      patches.push({ id, set: element, whole: element });
      count++;
      continue;
    }
    const changed = changedFields(before, element);
    if (Object.keys(changed).length > 0) patches.push({ id, set: changed });
  }
  return { patches, refused, differing };
}

/** How long input is collected. */
const COLLECT_MS = 100;
/** Showing what others do never takes more than about a third of the time. */
const SHOW_REST = 2;

export function connectEditor({
  editor,
  document,
  edit,
  isWritable,
  onRefused,
  onCount,
}: {
  editor: BoardEditor;
  document: BoardDocument;
  edit: (patches: readonly Patch[]) => void;
  isWritable: () => boolean;
  onRefused: (reasons: ReadonlySet<Refusal>) => void;
  /** Called with the number of elements, at once and whenever it is another one. */
  onCount: (count: number) => void;
}) {
  const view = new BoardView(document, document.ids());
  const waiting = new Set<string>();
  let collectTimer: ReturnType<typeof setTimeout> | undefined;
  let showTimer: ReturnType<typeof setTimeout> | undefined;
  let restMs = 0;

  const now = (ids: Iterable<string>) =>
    new Map<string, BoardElement | undefined>(
      [...ids].map((id) => [id, view.get(id)]),
    );

  function collect() {
    clearTimeout(collectTimer);
    collectTimer = undefined;
    const edits = editor.takeEdits();
    if (edits.length === 0) return;
    if (!isWritable()) return editor.show(now(edits.map(({ id }) => id)));
    const { patches, refused, differing } = checkEdits(
      document,
      view.withOrder(edits),
    );
    if (patches.length > 0) edit(patches);
    if (differing.size > 0) editor.show(now(differing));
    if (refused.size > 0) onRefused(refused);
  }

  function show(ids: Iterable<string>) {
    // First what was done here, or the editor would take it for what others see already.
    collect();
    editor.show(now(ids));
  }

  function showWaiting() {
    showTimer = undefined;
    const ids = [...waiting];
    waiting.clear();
    const start = performance.now();
    show(ids);
    restMs = SHOW_REST * (performance.now() - start);
  }

  const stops = [
    editor.onFree(show),
    editor.onEdit(() => (collectTimer ??= setTimeout(collect, COLLECT_MS))),
    document.onChange((ids, isOwn) => {
      const changed = view.update(ids);
      onCount(document.size);
      if (isOwn) return;
      changed.forEach((id) => waiting.add(id));
      if (waiting.size > 0) showTimer ??= setTimeout(showWaiting, restMs);
    }),
  ];
  editor.showAll(view.elements);
  onCount(document.size);

  return {
    collect,
    stop() {
      collect();
      clearTimeout(showTimer);
      stops.forEach((stop) => stop());
    },
  };
}
