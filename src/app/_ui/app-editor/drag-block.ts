import { useSyncExternalStore } from "react";
import {
  layDown,
  MAX_ROWS,
  movedTo,
  sizedTo,
  type AppBlock,
  type Rect,
} from "@/lib/apps/format";
import { EDGE, swallowClick, THRESHOLD } from "../drag";
import { boxOf, measure, placeAt, sizeAt, type Tracks } from "./tracks";

/**
 * Moving and sizing a block with mouse, pen or finger, and bringing in a new one from the list. While it is on its way
 * only the places of the blocks are told, to nobody but the grid. The block itself follows the pointer without React.
 *
 * What the pointer means is judged by the rows as they were before the movement, without the block that moves. The
 * present ones change with every block that makes way, and a block would jump to and fro between two places.
 */

export type Moving = "move" | "size" | "new";
export type Laid = {
  how: Moving;
  /** The one that is on its way, by its id and where it lands. */
  block: AppBlock;
  /** Where the others are meanwhile, and that one unless it is new. */
  places: ReadonlyMap<string, Rect>;
  /** How many rows there are to drop it on. */
  rows: number;
  /** Of the block itself while it is not in the grid. */
  size: { width: number; height: number } | null;
};

/** Rows that a drag offers below the last block, besides those that the block takes itself. */
const ROOM = 6;
/** Per frame. */
const SPEED = 12;

const bottomOf = (all: readonly Rect[]) =>
  Math.max(0, ...all.map(({ y, h }) => y + h));

export type BlockDrag = ReturnType<typeof createBlockDrag>;

export function createBlockDrag() {
  let laid: Laid | null = null;
  const listeners = new Set<() => void>();
  let stop: (() => void) | undefined;

  function tell(next: Laid | null) {
    if (next === laid) return;
    laid = next;
    for (const listener of listeners) listener();
  }

  return {
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    getLaid: () => laid,
    /** Breaks off what is on its way. */
    stop: () => stop?.(),
    start(
      event: Pick<
        PointerEvent,
        "button" | "pointerId" | "pointerType" | "clientX" | "clientY"
      >,
      how: Moving,
      {
        block,
        blocks,
        grid,
        area,
        chip,
        onDrop,
      }: {
        block: AppBlock;
        /** All of the page, the one that moves included. */
        blocks: readonly AppBlock[];
        grid: HTMLElement;
        /** What scrolls around the grid. */
        area: HTMLElement;
        /** Stands for a new one beside the pointer, hidden until then. */
        chip?: HTMLElement | null;
        onDrop: (block: AppBlock) => void;
      },
    ) {
      if (event.button !== 0) return;
      stop?.();
      const from = { x: event.clientX, y: event.clientY };
      let at = from;
      const element = [
        ...grid.querySelectorAll<HTMLElement>("[data-block]"),
      ].find((one) => one.dataset.block === block.id);
      let begun: {
        tracks: Tracks;
        /** Where in the grid the pointer went down. */
        grip: { x: number; y: number };
        /** Of the block before, in the grid. */
        box: ReturnType<typeof boxOf>;
        size: { width: number; height: number };
        rows: number;
      } | null = null;
      let frame = 0;

      const inGrid = () => {
        const { left, top } = grid.getBoundingClientRect();
        return { x: at.x - left, y: at.y - top };
      };
      function begin() {
        const { left, top } = grid.getBoundingClientRect();
        const { width = 0, height = 0 } =
          element?.getBoundingClientRect() ?? {};
        // Measured as if the block were not there.
        element?.style.setProperty("position", "absolute");
        const tracks = measure(grid);
        element?.style.removeProperty("position");
        begun = {
          ...{ tracks, box: boxOf(tracks, block), size: { width, height } },
          grip: { x: from.x - left, y: from.y - top },
          rows: Math.min(MAX_ROWS, bottomOf(blocks) + block.h + ROOM),
        };
        if (chip) chip.hidden = false;
        swallowClick();
        frame = requestAnimationFrame(scroll);
      }

      /** Null where a new one does not land. */
      function wanted(): AppBlock | null {
        const { tracks, grip, box, rows } = begun!;
        const point = inGrid();
        const by = { x: point.x - grip.x, y: point.y - grip.y };
        if (how === "size") {
          const size = sizeAt(tracks, block, {
            right: box.left + box.width + by.x,
            bottom: box.top + box.height + by.y,
          });
          return sizedTo(block, size.w, size.h);
        }
        let corner = { left: box.left + by.x, top: box.top + by.y };
        if (how === "new") {
          const edges = area.getBoundingClientRect();
          const isOver =
            at.x >= edges.left &&
            at.x <= edges.right &&
            at.y >= edges.top &&
            at.y <= edges.bottom;
          if (!isOver) return null;
          corner = {
            left: point.x - box.width / 2,
            top: point.y - tracks.row / 2,
          };
        }
        const { x, y } = placeAt(tracks, corner);
        return movedTo(block, x, Math.min(y, rows - block.h));
      }

      function follow() {
        if (how === "new") {
          if (!chip) return;
          chip.style.left = `${at.x + 12}px`;
          chip.style.top = `${at.y + 12}px`;
        } else if (how === "move" && element) {
          const { grip, box, size } = begun!;
          const point = inGrid();
          const { width, height } = grid.getBoundingClientRect();
          const within = (value: number, most: number) =>
            Math.max(0, Math.min(value, most));
          element.style.left = `${within(box.left + point.x - grip.x, width - size.width)}px`;
          element.style.top = `${within(box.top + point.y - grip.y, height - size.height)}px`;
        }
      }

      function update() {
        const next = wanted();
        const places = next && layDown(blocks, next);
        const now = laid?.block;
        const isThere =
          next && now
            ? next.x === now.x &&
              next.y === now.y &&
              next.w === now.w &&
              next.h === now.h
            : next === (now ?? null);
        // No room below: it stays where it was the last time.
        if (!isThere && (places || !next)) {
          tell(
            next && {
              ...{ how, block: next, rows: begun!.rows },
              places: new Map(places!.map((one) => [one.id, one])),
              size: how === "move" ? begun!.size : null,
            },
          );
        }
        follow();
      }

      function scroll() {
        frame = requestAnimationFrame(scroll);
        if (how === "new" && !laid) return;
        const edges = area.getBoundingClientRect();
        const by =
          at.y < edges.top + EDGE
            ? -SPEED
            : at.y > edges.bottom - EDGE
              ? SPEED
              : 0;
        if (by === 0) return;
        const before = area.scrollTop;
        area.scrollBy(0, by);
        if (area.scrollTop !== before) update();
      }

      const move = (next: PointerEvent) => {
        if (next.pointerId !== event.pointerId) return;
        // Let go where this window did not hear of it.
        if (next.pointerType === "mouse" && next.buttons === 0) return end();
        at = { x: next.clientX, y: next.clientY };
        if (!begun) {
          if (Math.hypot(at.x - from.x, at.y - from.y) < THRESHOLD) return;
          begin();
        }
        update();
      };
      function end() {
        cancelAnimationFrame(frame);
        if (chip) chip.hidden = true;
        for (const name of ["left", "top"]) element?.style.removeProperty(name);
        window.removeEventListener("pointermove", move);
        window.removeEventListener("pointerup", up);
        window.removeEventListener("pointercancel", cancel);
        window.removeEventListener("blur", end);
        window.removeEventListener("keydown", key, true);
        stop = undefined;
        tell(null);
      }
      const up = (next: PointerEvent) => {
        if (next.pointerId !== event.pointerId) return;
        const landed = laid?.block;
        end();
        if (landed) onDrop(landed);
      };
      const cancel = (next: PointerEvent) => {
        if (next.pointerId === event.pointerId) end();
      };
      const key = (next: KeyboardEvent) => {
        if (next.key === "Escape" && begun) end();
        // Nothing else may change the page under a block that is on its way.
        if (begun) {
          next.preventDefault();
          next.stopPropagation();
        }
      };
      window.addEventListener("pointermove", move);
      window.addEventListener("pointerup", up);
      window.addEventListener("pointercancel", cancel);
      window.addEventListener("blur", end);
      window.addEventListener("keydown", key, true);
      stop = end;
    },
  };
}

export const useLaid = ({ subscribe, getLaid }: BlockDrag) =>
  useSyncExternalStore(subscribe, getLaid, () => null);
