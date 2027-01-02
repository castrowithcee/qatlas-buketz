"use client";

import { useEffect, useRef } from "react";
import type { AnyPresentation } from "../presentations";

export type OpenView = {
  /** Undefined: the one that goes without. */
  view?: string;
  presentation: AnyPresentation;
};

/** The views of a page with a bar above them. */
export type Views = {
  shown: OpenView;
  /** What the address of the page opens by itself. */
  first: OpenView;
  /** The ids of all of them. */
  known: (string | undefined)[];
};

export type Spot = {
  element: HTMLElement;
  /** `page`: the whole content area, `place`: below head and tabs, `part`: below a bar of the page. */
  level: "page" | "place" | "part";
  /** Of a part: the address of the page, or with `isBelow` one above all pages with the same frame. */
  path?: string;
  isBelow?: boolean;
  views?: Views;
};

const spots = new Set<Spot>();
/** What the pages seen so far open by themselves, by address. */
const firstViews = new Map<string, AnyPresentation>();

export const allSpots = (): Spot[] => [...spots];
export const firstViewOf = (path: string) => firstViews.get(path);

/**
 * Where the form of the next page appears while it loads. What follows in the same element is what it stands for.
 * `place` is set by PlacePage. Put a `part` below what stays when one goes on from here.
 */
export function LoadingSpot({
  level,
  path,
  isBelow,
  views,
  className,
}: Omit<Spot, "element"> & { className?: string }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const spot = { element: ref.current!, level, path, isBelow, views };
    spots.add(spot);
    if (path && views) firstViews.set(path, views.first.presentation);
    return () => void spots.delete(spot);
  });
  return <div ref={ref} data-loading-spot className={className} />;
}
