import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type RefObject,
} from "react";
import { followChanges, type Change } from "./follow-changes";
import { useNear } from "./use-near";

/** What the blocks of a page have in common that show something living, such as a base or an app. */

const keys = new WeakMap<HTMLElement, string>();
let given = 0;
/** The same key for the same element, however often the blocks around it change. */
export function elementKey(element: HTMLElement): string {
  const key = keys.get(element) ?? `block ${++given}`;
  keys.set(element, key);
  return key;
}

/** Keeps what is read in its place when a block above it gets the height of what it shows. */
function holdPlace(element: HTMLElement): () => void {
  if (CSS.supports("overflow-anchor", "auto")) return () => {};
  let height = element.offsetHeight;
  const observer = new ResizeObserver(() => {
    const change = element.offsetHeight - height;
    height += change;
    // Later it is somebody who changes it.
    if (element.querySelector("[aria-busy=false]")) observer.disconnect();
    if (element.getBoundingClientRect().top >= 0) return;
    let around = element.parentElement;
    while (around && !/auto|scroll/.test(getComputedStyle(around).overflowY)) {
      around = around.parentElement;
    }
    (around ?? document.scrollingElement!).scrollTop += change;
  });
  observer.observe(element);
  return () => observer.disconnect();
}

/** Whether the block has come near the window so far. Nothing of it is loaded before. */
export function useCameNear(element: HTMLElement): boolean {
  const block = useRef(element);
  const isNear = useNear(block);
  const [hasCome, setCome] = useState(false);
  if (isNear && !hasCome) setCome(true);
  useEffect(() => holdPlace(element), [element]);
  return hasCome;
}

/** What a change may do to the blocks: `named` to how they are called or whether they are there, `shown` to the rest. */
export type Effect = { named: boolean; shown: boolean };

/**
 * Follows the changes that concern the blocks. Returns the count of those after which they load anew, and tells when
 * one of them may have another name by now, be hidden or be there again.
 */
export function useBlockChanges(
  workspaceId: string,
  effectOf: (change: Change) => Effect,
  onNamed: () => void,
): number {
  const [round, setRound] = useState(0);
  const latest = useRef({ effectOf, onNamed });
  useEffect(() => {
    latest.current = { effectOf, onNamed };
  });
  useEffect(() => {
    let isNamed = false;
    let isShown = false;
    // The first one says only that the stream has begun, as the blocks do with what they load.
    let isFirst = true;
    const following = followChanges({
      workspaceId,
      concerns(change: Change) {
        const { named, shown } = latest.current.effectOf(change);
        isNamed ||= named;
        isShown ||= shown;
        return named || shown;
      },
      refresh() {
        following.refreshed();
        const hasMissed = !isNamed && !isShown && !isFirst;
        isFirst = false;
        if (isNamed || hasMissed) latest.current.onNamed();
        if (isShown || hasMissed) setRound((count) => count + 1);
        isNamed = isShown = false;
      },
      onConnection: () => {},
    });
    return following.stop;
  }, [workspaceId]);
  return round;
}

/** Until then the editor takes the place of the HTML, unless it cannot. */
const EDITOR_MS = 4_000;

/**
 * The blocks in the HTML of a page, which stands before `mark`. `read` gives what a block names, with a place for what
 * it shows, and stays the same one. `isWaiting`: an editor is on its way that shows them itself. `isDue`: it is not.
 */
export function useBlocksInHtml<T>(
  mark: RefObject<HTMLElement | null>,
  selector: string,
  read: (block: HTMLElement) => T,
  isWaiting: boolean,
): { blocks: T[]; isDue: boolean } {
  const [blocks, setBlocks] = useState<T[]>([]);
  const [isLate, setLate] = useState(false);
  useEffect(() => {
    if (!isWaiting) return;
    const timer = setTimeout(() => setLate(true), EDITOR_MS);
    return () => clearTimeout(timer);
  }, [isWaiting]);
  const isDue = !isWaiting || isLate;
  const find = useCallback(
    (around: Element) =>
      [...around.querySelectorAll<HTMLElement>(selector)].map(read),
    [selector, read],
  );
  useEffect(() => {
    if (!isDue) return;
    const around = mark.current!.parentElement!;
    // Another text of the page brings other elements.
    const observer = new MutationObserver(update);
    function update() {
      for (const element of [around, around.querySelector(".page-content")]) {
        if (element) observer.observe(element, { childList: true });
      }
      const found = find(around);
      setBlocks((now) => (now.length + found.length === 0 ? now : found));
    }
    update();
    return () => observer.disconnect();
  }, [mark, isDue, find]);
  return { blocks, isDue };
}

/** The place in a block of the HTML for what it shows, marked with this attribute of `data-`. */
export function placeIn(block: HTMLElement, attribute: string): HTMLElement {
  const there = block.querySelector<HTMLElement>(`:scope > [${attribute}]`);
  if (there) return there;
  const element = document.createElement("div");
  element.setAttribute(attribute, "");
  block.append(element);
  return element;
}
