import { useEffect, useEffectEvent, type RefObject } from "react";

/**
 * Two fingers on an area. `begin` and `move` get the middle between them, `move` also how far apart
 * they are compared to the beginning, `end` follows a move. What one of them had picked up is put back.
 */
export function usePinch(
  area: RefObject<HTMLElement | null>,
  on: {
    begin: (x: number) => void;
    move: (by: number, x: number) => void;
    end: () => void;
  },
) {
  const begin = useEffectEvent(on.begin);
  const move = useEffectEvent(on.move);
  const end = useEffectEvent(on.end);
  useEffect(() => {
    const element = area.current!;
    let apart = 0;
    let isMoved = false;
    let first: number | null = null;
    const read = ({ touches: [one, other] }: TouchEvent) => ({
      apart: Math.hypot(
        one!.clientX - other!.clientX,
        one!.clientY - other!.clientY,
      ),
      x: (one!.clientX + other!.clientX) / 2,
    });
    const listeners = {
      pointerdown(event: PointerEvent) {
        if (event.isPrimary) first = event.pointerId;
      },
      touchstart(event: TouchEvent) {
        if (event.touches.length !== 2) return;
        event.preventDefault();
        if (first !== null) {
          window.dispatchEvent(
            new PointerEvent("pointercancel", { pointerId: first }),
          );
        }
        const now = read(event);
        apart = Math.max(1, now.apart);
        isMoved = false;
        begin(now.x);
      },
      touchmove(event: TouchEvent) {
        if (apart === 0 || event.touches.length < 2) return;
        if (event.cancelable) event.preventDefault();
        isMoved = true;
        const now = read(event);
        move(now.apart / apart, now.x);
      },
      touchend({ touches }: TouchEvent) {
        if (apart === 0 || touches.length > 1) return;
        apart = 0;
        if (isMoved) end();
      },
    };
    const all = [
      ...Object.entries(listeners),
      ["touchcancel", listeners.touchend] as const,
    ] as [string, EventListener][];
    // Not from React, whose listeners are passive: the page would scroll or zoom.
    for (const [kind, listener] of all) {
      element.addEventListener(kind, listener, { passive: false });
    }
    return () => {
      for (const [kind, listener] of all) {
        element.removeEventListener(kind, listener);
      }
    };
  }, [area]);
}
