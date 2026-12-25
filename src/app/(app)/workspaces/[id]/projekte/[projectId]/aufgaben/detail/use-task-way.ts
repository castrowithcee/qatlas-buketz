import { useRouter } from "next/navigation";
import { useEffect, useEffectEvent, useRef } from "react";

/**
 * The way from an open task to another one and back to the view, which stays behind it. Another task takes the
 * place of the open one, so that going back still leads to the view. Returns what closes the task.
 */
export function useTaskWay(
  /** Where a link to a task leads, null for any other link. */
  addressOf: (link: URL) => string | null,
  isOpen = true,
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
    const how = way.current === "left" ? "push" : "replace";
    way.current = "open";
    router[how](address, { scroll: false });
  });
  const isBack = useEffectEvent(() => {
    if (way.current !== "leaving") return;
    way.current = addressOf(new URL(window.location.href)) ? "open" : "left";
    const next = chosen.current;
    chosen.current = null;
    if (next !== null) go(next);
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
    const onBack = () => isBack();
    document.addEventListener("click", onClick, true);
    window.addEventListener("popstate", onBack);
    return () => {
      document.removeEventListener("click", onClick, true);
      window.removeEventListener("popstate", onBack);
    };
  }, [isOpen]);

  return () => {
    chosen.current = null;
    if (way.current !== "open") return;
    way.current = "leaving";
    router.back();
  };
}
