"use client";

import { useSyncExternalStore, type ReactNode } from "react";
import { createPortal } from "react-dom";

// The head of a place belongs to its layout, which renders beside the page and not around it.
let slot: HTMLElement | null = null;
const listeners = new Set<() => void>();

function setSlot(element: HTMLElement | null) {
  slot = element;
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

/** Where the head of a place shows the main action of the page below it. */
export const PlaceActionSlot = () => <div ref={setSlot} className="flex" />;

/** Puts the main action of a page into the head of its place. */
export function PlaceAction({ children }: { children: ReactNode }) {
  const element = useSyncExternalStore(
    subscribe,
    () => slot,
    () => null,
  );
  return element && createPortal(children, element);
}
