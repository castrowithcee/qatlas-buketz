"use client";

import { useRef, type ReactNode } from "react";
import { useHeightVar } from "./use-height-var";

/** Head and tabs of a place. They stay in sight over an item that is shown as a whole page. */
export function PlaceHead({ children }: { children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  useHeightVar(ref, "--place-head");
  return (
    <div ref={ref} data-place-head className="min-w-0">
      {children}
    </div>
  );
}
