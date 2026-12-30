"use client";

import {
  useEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type PointerEvent,
} from "react";
import { Icon } from "../icons";
import { pan, WHOLE, zoom, type View } from "./zoom";

const STEP = 1.5;
const MOVE = 48;
const ARROWS: Record<string, { x: number; y: number }> = {
  ArrowLeft: { x: MOVE, y: 0 },
  ArrowRight: { x: -MOVE, y: 0 },
  ArrowUp: { x: 0, y: MOVE },
  ArrowDown: { x: 0, y: -MOVE },
};
const CONTROL =
  "rounded-control hover:bg-active flex h-8 min-w-[34px] items-center justify-center text-sm pointer-coarse:h-11 pointer-coarse:min-w-11";

/** A position of the window, from the middle of the element. */
function fromMiddle(node: HTMLElement, x: number, y: number) {
  const { left, top, width, height } = node.getBoundingClientRect();
  return { x: x - left - width / 2, y: y - top - height / 2 };
}

/** A picture to enlarge and move, with buttons, keys, the wheel and two fingers. */
export function ImageZoom({ src, name }: { src: string; name: string }) {
  const [view, setView] = useState<View>(WHOLE);
  const area = useRef<HTMLDivElement>(null);
  const pointers = useRef(new Map<number, { x: number; y: number }>());

  const box = () => area.current!.getBoundingClientRect();
  const enlarge = (factor: number) =>
    setView((now) => zoom(now, factor, { x: 0, y: 0 }, box()));

  // React cannot keep the wheel from scrolling the page as well.
  const scale = useRef(view.scale);
  useEffect(() => {
    scale.current = view.scale;
  }, [view.scale]);
  useEffect(() => {
    const node = area.current!;
    function onWheel(event: WheelEvent) {
      // The whole picture cannot get smaller, so the page scrolls on.
      if (scale.current === 1 && event.deltaY > 0) return;
      event.preventDefault();
      const factor = Math.exp(-event.deltaY * 0.002);
      const at = fromMiddle(node, event.clientX, event.clientY);
      setView((now) => zoom(now, factor, at, box()));
    }
    node.addEventListener("wheel", onWheel, { passive: false });
    return () => node.removeEventListener("wheel", onWheel);
  }, []);

  function onKeyDown(event: KeyboardEvent) {
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    const by = ARROWS[event.key];
    if (by && view.scale > 1) setView((now) => pan(now, by, box()));
    else if (event.key === "+" || event.key === "=") enlarge(STEP);
    else if (event.key === "-") enlarge(1 / STEP);
    else if (event.key === "0") setView(WHOLE);
    else return;
    event.preventDefault();
  }

  function onPointerMove(event: PointerEvent) {
    const before = pointers.current.get(event.pointerId);
    if (!before) return;
    const now = { x: event.clientX, y: event.clientY };
    const other = [...pointers.current].find(
      ([id]) => id !== event.pointerId,
    )?.[1];
    pointers.current.set(event.pointerId, now);
    const by = { x: now.x - before.x, y: now.y - before.y };
    if (!other) return setView((seen) => pan(seen, by, box()));
    const apart = (from: { x: number; y: number }) =>
      Math.hypot(from.x - other.x, from.y - other.y);
    const factor = apart(now) / (apart(before) || 1);
    const at = fromMiddle(
      area.current!,
      (now.x + other.x) / 2,
      (now.y + other.y) / 2,
    );
    setView((seen) =>
      pan(zoom(seen, factor, at, box()), { x: by.x / 2, y: by.y / 2 }, box()),
    );
  }

  const release = (event: PointerEvent) =>
    pointers.current.delete(event.pointerId);

  return (
    <div
      role="group"
      tabIndex={0}
      aria-label={`Bild „${name}“. Plus und Minus vergrößern, Pfeiltasten verschieben, 0 zeigt das ganze Bild.`}
      onKeyDown={onKeyDown}
      className="relative flex w-full min-w-0 flex-col items-center gap-2"
    >
      <div
        ref={area}
        onPointerDown={(event) => {
          event.currentTarget.setPointerCapture(event.pointerId);
          pointers.current.set(event.pointerId, {
            x: event.clientX,
            y: event.clientY,
          });
        }}
        onPointerMove={onPointerMove}
        onPointerUp={release}
        onPointerCancel={release}
        className={`flex max-w-full justify-center overflow-hidden ${view.scale > 1 ? "cursor-grab touch-none" : "touch-pan-x touch-pan-y"}`}
      >
        {/* next/image would fetch it again on the server, without the session. */}
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img
          src={src}
          alt={name}
          draggable={false}
          style={{
            transform: `translate(${view.x}px, ${view.y}px) scale(${view.scale})`,
          }}
          className="max-h-[65dvh] max-w-full object-contain select-none"
        />
      </div>
      <div className="bg-surface border-control rounded-control flex self-start border">
        <button
          type="button"
          aria-label="Verkleinern"
          onClick={() => enlarge(1 / STEP)}
          className={CONTROL}
        >
          <Icon name="minus" />
        </button>
        <button
          type="button"
          data-tip="Ganze Größe"
          aria-label={`Ganze Größe, jetzt ${Math.round(view.scale * 100)} %`}
          onClick={() => setView(WHOLE)}
          className={`${CONTROL} min-w-14 tabular-nums`}
        >
          {`${Math.round(view.scale * 100)} %`}
        </button>
        <button
          type="button"
          aria-label="Vergrößern"
          onClick={() => enlarge(STEP)}
          className={CONTROL}
        >
          <Icon name="plus" />
        </button>
      </div>
    </div>
  );
}
