import { useSyncExternalStore } from "react";

/**
 * For tests alone: next/navigation as far as a table uses it, which like the one of the app also tells what
 * the history was changed to.
 */

const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};
const changed = () => {
  for (const listener of listeners) listener();
};

const search = () => window.location.search;
const path = () => window.location.pathname;

export const useSearchParams = () =>
  new URLSearchParams(useSyncExternalStore(subscribe, search, search));
export const usePathname = () => useSyncExternalStore(subscribe, path, path);
/** What the router was asked for in place of the address. */
export const replaced: string[] = [];
const router = {
  push() {},
  replace: (address: string) => void replaced.push(address),
  refresh() {},
};
export const useRouter = () => router;

const { pushState, replaceState } = History.prototype;
/** What going back leads to, the last one last. */
export const past: string[] = [];

const now = () => window.location.pathname + window.location.search;
History.prototype.pushState = function (...args) {
  past.push(now());
  pushState.apply(this, args);
  changed();
};
History.prototype.replaceState = function (...args) {
  replaceState.apply(this, args);
  changed();
};
History.prototype.back = () => goTo(past.pop()!);

/** Leaves the history as it is. */
export function goTo(address: string) {
  replaceState.call(window.history, null, "", address);
  changed();
}
export function resetAddress() {
  past.length = 0;
  replaced.length = 0;
  goTo("/");
}
