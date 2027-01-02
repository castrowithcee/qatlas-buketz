import { useRouter } from "next/navigation";
import { useEffect, useEffectEvent, useRef } from "react";

/**
 * Whether the page has this address already. Going there again empties the view behind an open task: Next.js loads all
 * of the page anew for its own address, and the server knows no view behind the task then.
 */
export function isHere(address: string): boolean {
  const { pathname, search } = window.location;
  return [pathname, pathname + search].includes(address);
}

/**
 * The way from an open task to another one and back to the view, which stays behind it. Another task takes the
 * place of the open one, so that going back still leads to the view. Returns what closes the task.
 */
export function useTaskWay(
  /** Where a link to a task leads, null for any other link. */
  addressOf: (link: URL) => string | null,
  isOpen = true,
  /** Present while another task is opening in the place of the open one. */
  giveUp?: () => void,
): () => void {
  const router = useRouter();
  /** Going back takes a moment, and the task stays until the view is there again. */
  const way = useRef<"open" | "leaving" | "left">("open");
  /** Chosen meanwhile. */
  const chosen = useRef<string>(null);
  useEffect(() => {
    way.current = "open";
  }, [isOpen]);

  const go = useEffectEvent((address: string) => {
    if (way.current === "leaving") {
      chosen.current = address;
      return;
    }
    if (way.current === "open" && isHere(address)) return giveUp?.();
    const how = way.current === "left" ? "push" : "replace";
    way.current = "open";
    router[how](address, { scroll: false });
  });
  const follow = useEffectEvent((event: MouseEvent) => {
    const { button, metaKey, ctrlKey, shiftKey, altKey } = event;
    if (button !== 0 || metaKey || ctrlKey || shiftKey || altKey) return;
    const link = (event.target as Element).closest<HTMLAnchorElement>(
      "a[href]",
    );
    if (!link || link.target) return;
    const address = addressOf(new URL(link.href));
    if (address === null) return;
    // next/link leaves a prevented click alone.
    event.preventDefault();
    go(address);
  });
  useEffect(() => {
    if (!isOpen) return;
    const onClick = (event: MouseEvent) => follow(event);
    document.addEventListener("click", onClick, true);
    return () => document.removeEventListener("click", onClick, true);
  }, [isOpen]);

  return () => {
    chosen.current = null;
    if (way.current !== "open") return;
    way.current = "leaving";
    // Not in an effect: the task can be gone before its turn comes.
    window.addEventListener(
      "popstate",
      () => {
        const next = chosen.current;
        chosen.current = null;
        const isAtTask = addressOf(new URL(window.location.href)) !== null;
        way.current = isAtTask || next !== null ? "open" : "left";
        if (next !== null) {
          router[isAtTask ? "replace" : "push"](next, { scroll: false });
        }
      },
      { once: true },
    );
    router.back();
  };
}
