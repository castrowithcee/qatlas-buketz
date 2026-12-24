/** Marks for a short while what an agent has just changed. Lies over the page and moves nothing in it. */

import type { Editor } from "@tiptap/core";
import { useEffect, useState, type RefObject } from "react";
import { Actor } from "../actor";
import type { AgentChange, Presence } from "./presence";

export const MARK_MS = 8_000;
/** More names than this at once only cover the page. All blocks stay framed. */
const MAX_LABELS = 20;

type Box = {
  id: string;
  by: AgentChange["by"];
  top: number;
  left: number;
  width: number;
  height: number;
  /** Whether it stands on the right half, where the label ends at its right edge. */
  isRight: boolean;
};

/** Where the marked blocks are now. Of a block and what is inside of it only the inner one. */
function measure(
  editor: Editor,
  marked: Map<string, AgentChange["by"]>,
  area: HTMLElement,
): Box[] {
  const found: { id: string; pos: number; end: number }[] = [];
  editor.state.doc.descendants((node, pos) => {
    if (marked.has(node.attrs.id)) {
      while (found.length > 0 && found.at(-1)!.end > pos) found.pop();
      found.push({ id: node.attrs.id, pos, end: pos + node.nodeSize });
    }
    return !node.isTextblock;
  });
  const origin = area.getBoundingClientRect();
  return found.flatMap(({ id, pos }) => {
    const dom = editor.view.nodeDOM(pos);
    if (!(dom instanceof HTMLElement)) return [];
    const box = dom.getBoundingClientRect();
    // A wide table reaches out of the page, a mark would let all of it scroll sideways.
    const left = Math.max(box.left, origin.left);
    const width = Math.min(box.right, origin.right) - left;
    if (width < 0) return [];
    const { top, height } = box;
    return {
      id,
      by: marked.get(id)!,
      top: top - origin.top,
      left: left - origin.left,
      width,
      height,
      isRight: left - origin.left + width / 2 >= origin.width / 2,
    };
  });
}

export function AgentMarks({
  editor,
  presence,
  area,
  message = "Ein Agent hat diese Seite geändert.",
}: {
  editor: Editor;
  presence: Presence;
  area: RefObject<HTMLElement | null>;
  message?: string;
}) {
  const [changes, setChanges] = useState<AgentChange[]>([]);
  const [boxes, setBoxes] = useState<Box[]>([]);

  useEffect(() => {
    const timers = new Set<ReturnType<typeof setTimeout>>();
    const stop = presence.onAgent((change) => {
      setChanges((before) => [...before, change]);
      const timer = setTimeout(() => {
        timers.delete(timer);
        setChanges((before) => before.filter((it) => it !== change));
      }, MARK_MS);
      timers.add(timer);
    });
    return () => {
      stop();
      timers.forEach(clearTimeout);
      setChanges([]);
    };
  }, [presence]);

  useEffect(() => {
    const element = area.current;
    if (!element || changes.length === 0) return;
    const marked = new Map(
      changes.flatMap(({ blocks, by }) => blocks.map((id) => [id, by])),
    );
    let frame: number | undefined;
    const schedule = () => {
      frame ??= requestAnimationFrame(() => {
        frame = undefined;
        setBoxes(measure(editor, marked, element));
      });
    };
    schedule();
    editor.on("transaction", schedule);
    // A table scrolls in itself, pictures and the window change the height.
    element.addEventListener("scroll", schedule, true);
    const resized = new ResizeObserver(schedule);
    resized.observe(element);
    return () => {
      if (frame !== undefined) cancelAnimationFrame(frame);
      editor.off("transaction", schedule);
      element.removeEventListener("scroll", schedule, true);
      resized.disconnect();
    };
  }, [editor, area, changes]);

  const isMarked = changes.length > 0;
  return (
    <>
      {/* Says it once, however much is changed while the marks are there. */}
      <p role="status" className="sr-only">
        {isMarked && message}
      </p>
      <div aria-hidden="true" className="pointer-events-none">
        {isMarked &&
          boxes.map(({ id, by, isRight, ...place }, index) => (
            <div
              key={id}
              data-agent-mark={id}
              className="border-accent rounded-control absolute border-2 border-dashed"
              style={place}
            >
              {index < MAX_LABELS && (
                <div
                  className={`border-accent bg-surface rounded-control absolute bottom-full w-max max-w-[min(18rem,75vw)] border px-1 text-xs ${isRight ? "right-0" : "left-0"}`}
                >
                  <Actor
                    actor={{
                      type: "agent",
                      tokenName: by?.tokenName ?? null,
                      account: by
                        ? by.name === null
                          ? null
                          : { name: by.name }
                        : undefined,
                    }}
                  />
                </div>
              )}
            </div>
          ))}
      </div>
    </>
  );
}
