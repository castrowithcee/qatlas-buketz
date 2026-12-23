import type { Editor } from "@tiptap/core";
import { useLayoutEffect, useRef, useState } from "react";
import type { FocusEvent as BlurEvent, KeyboardEvent, MouseEvent } from "react";

const EDGE_KEYS: Record<string, (at: number, count: number) => number> = {
  ArrowRight: (at, count) => (at + 1) % count,
  ArrowLeft: (at, count) => (at - 1 + count) % count,
  Home: () => 0,
  End: (_, count) => count - 1,
};

/**
 * What a bar of tools needs that works on the text without taking the focus from it. Alt+F10 leads into it, Escape
 * back, and the arrows from one tool to the next.
 */
export function useToolbar(editor: Editor) {
  const box = useRef<HTMLDivElement>(null);
  /** In the text or in the bar. */
  const [hasFocus, setFocus] = useState(() => editor.view.hasFocus());

  // Right away, or a focus between the first render and this is missed.
  useLayoutEffect(() => {
    const { dom } = editor.view;
    const focus = () => setFocus(true);
    const blur = ({ relatedTarget }: FocusEvent) =>
      setFocus(box.current?.contains(relatedTarget as Element | null) ?? false);
    const key = (event: globalThis.KeyboardEvent) => {
      if (event.key !== "F10" || !event.altKey || !box.current) return;
      event.preventDefault();
      box.current.querySelector("button")?.focus();
    };
    dom.addEventListener("focus", focus);
    dom.addEventListener("blur", blur);
    dom.addEventListener("keydown", key);
    return () => {
      dom.removeEventListener("focus", focus);
      dom.removeEventListener("blur", blur);
      dom.removeEventListener("keydown", key);
    };
  }, [editor]);

  return {
    box,
    hasFocus,
    handlers: {
      onKeyDown(event: KeyboardEvent<HTMLElement>) {
        const target = event.target as HTMLElement;
        if (target.closest('[role="menu"], form')) return;
        if (event.key === "Escape") {
          event.preventDefault();
          editor.view.focus();
          return;
        }
        const list = [
          ...event.currentTarget.querySelectorAll<HTMLElement>("button"),
        ].filter((it) => !it.closest('[role="menu"]'));
        const at = list.indexOf(target);
        const next = EDGE_KEYS[event.key]?.(at, list.length);
        if (next === undefined) return;
        event.preventDefault();
        list[next]?.focus();
      },
      onMouseDown(event: MouseEvent) {
        // Otherwise a click takes the focus out of the text, and with it the bar and the on-screen keyboard.
        if (!(event.target as Element).closest("input")) event.preventDefault();
      },
      onBlur({ relatedTarget }: BlurEvent) {
        const isInside =
          box.current?.contains(relatedTarget) ||
          editor.view.dom.contains(relatedTarget);
        if (!isInside) setFocus(false);
      },
    },
  };
}
