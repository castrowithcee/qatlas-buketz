"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { flushSync } from "react-dom";
import { Button } from "@/app/_ui/button";
import type { Saving } from "@/app/_ui/use-save";
import type { Values } from "../values";

/**
 * Switches between reading and editing a text. An input that is not saved keeps it open, also when
 * the task is opened again. `form` goes to the form, `edit` is the button that opens it.
 */
export function useTextEditor(save: Saving<Values>) {
  const form = useRef<HTMLFormElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const editing = open || save.unsent;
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
  return {
    form,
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
          onClick={() => {
            // At once, because phones open the keyboard only while the tap is handled.
            flushSync(() => setOpen(true));
            form.current
              ?.querySelector<HTMLElement>(
                'textarea, input:not([type="hidden"]):not([type="radio"])',
              )
              ?.focus();
          }}
        >
          {text}
        </Button>
      </span>
    ),
  };
}
