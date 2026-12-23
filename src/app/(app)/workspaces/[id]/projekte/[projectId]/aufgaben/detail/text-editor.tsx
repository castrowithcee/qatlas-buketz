"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { flushSync } from "react-dom";
import { Button } from "@/app/_ui/button";

/**
 * Switches between reading and editing a text. An input that is not saved keeps it open, also when
 * the task is opened again. `form` goes to the form, `edit` is the button that opens it. Another one
 * gets `button` and calls `open`.
 */
export function useTextEditor(save: { unsent: boolean }) {
  const form = useRef<HTMLFormElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const [isOpen, setOpen] = useState(false);
  const editing = isOpen || save.unsent;
  const before = useRef(editing);
  useEffect(() => {
    const { activeElement, body } = document;
    if (
      before.current &&
      !editing &&
      (activeElement === body || form.current?.contains(activeElement))
    ) {
      button.current?.focus();
    }
    before.current = editing;
  }, [editing]);
  function open() {
    // At once, because phones open the keyboard only while the tap is handled.
    flushSync(() => setOpen(true));
    form.current
      ?.querySelector<HTMLElement>(
        'textarea, input:not([type="hidden"]):not([type="radio"])',
      )
      ?.focus();
  }
  return {
    form,
    button,
    open,
    editing,
    /** Closes once there is nothing left to save. */
    close: () => setOpen(false),
    edit: (label: string, text?: ReactNode) => (
      <span className={`noscript:hidden ${editing ? "hidden" : ""}`}>
        <Button
          ref={button}
          look={text ? "secondary" : "quiet"}
          icon="edit"
          label={text ? undefined : label}
          onClick={open}
        >
          {text}
        </Button>
      </span>
    ),
  };
}
