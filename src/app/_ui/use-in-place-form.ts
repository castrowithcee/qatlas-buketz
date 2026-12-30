"use client";

import {
  useEffect,
  useRef,
  useState,
  type FocusEvent,
  type FormEvent,
  type KeyboardEvent,
} from "react";
import { isUnreadable } from "./carrier";
import type { Saving } from "./use-save";

/**
 * The form of an input that stands in the place of a value and is saved without a button: on Enter and once the focus
 * leaves all of its parts. Escape takes back what was entered since it opened.
 */
export function useInPlaceForm<T>({
  save,
  isOpen,
  editing = isOpen,
  before,
  isMissing = () => false,
  onClose,
}: {
  save: Pick<
    Saving<T>,
    "value" | "unsent" | "message" | "edit" | "discard" | "save"
  >;
  isOpen: boolean;
  /** Whether the input is there. A choice is open without one. */
  editing?: boolean;
  /** What there was when it opened. */
  before: { value: T; unsent: boolean };
  /** Whether it is empty and must not be, which takes back what was entered. */
  isMissing?: () => boolean;
  /** `byKey`: the focus belongs back to what opened it. */
  onClose: (byKey: boolean) => void;
}) {
  const [invalid, setInvalid] = useState(false);
  const edited = useRef(false);

  const pressed = useRef(false);
  useEffect(() => {
    if (!isOpen) return;
    const follow = ({ type }: Event) => {
      pressed.current = type === "pointerdown";
    };
    const types = ["pointerdown", "pointerup", "pointercancel"];
    for (const type of types) window.addEventListener(type, follow, true);
    return () => {
      for (const type of types) window.removeEventListener(type, follow, true);
      pressed.current = false;
    };
  }, [isOpen]);

  function takeBack() {
    if (!edited.current) return;
    if (before.unsent) save.edit(before.value);
    else save.discard();
  }

  /** False when the browser cannot read what is entered: the input then stays as it is. */
  function store(form: HTMLFormElement, always: boolean) {
    const hasUnread = [...form.elements].some(
      (one) => one instanceof HTMLInputElement && isUnreadable(one),
    );
    if (isMissing() && !hasUnread) {
      takeBack();
      return true;
    }
    const valid = form.checkValidity();
    setInvalid(!valid);
    if (valid && (always || edited.current)) save.save();
    return valid;
  }

  return {
    problem: invalid
      ? "Diese Eingabe ist unvollständig oder ungültig. Sie ist nicht gespeichert."
      : save.message,
    /** For an input that opens again. */
    begin() {
      edited.current = false;
      setInvalid(false);
    },
    /** `isPicked`: complete by itself, so that it is saved at once. */
    enter(value: T, isPicked = false) {
      edited.current = !isPicked;
      setInvalid(false);
      save.edit(value);
      if (isPicked) save.save();
    },
    form: {
      onSubmit(event: FormEvent<HTMLFormElement>) {
        event.preventDefault();
        if (!editing) save.save();
        else if (store(event.currentTarget, true)) onClose(true);
      },
      onKeyDown(event: KeyboardEvent<HTMLFormElement>) {
        if (!editing) return;
        // The keys belong to the input method, and Escape must not reach a surrounding sheet.
        if (event.nativeEvent.isComposing) return event.stopPropagation();
        if (event.key === "Escape") {
          event.preventDefault();
          // A surrounding sheet must stay open.
          event.stopPropagation();
          takeBack();
          onClose(true);
        } else if (
          event.key === "Enter" &&
          (event.ctrlKey || event.metaKey) &&
          event.target instanceof HTMLTextAreaElement
        ) {
          event.preventDefault();
          event.currentTarget.requestSubmit();
        }
      },
      onBlur(event: FocusEvent<HTMLFormElement>) {
        const form = event.currentTarget;
        const isWithin = () => form.contains(document.activeElement);
        // Still within after the event: only the window lost the focus.
        if (!editing || form.contains(event.relatedTarget) || isWithin()) {
          return;
        }
        // What it belongs to was deleted by somebody else: the input waits for it to come back.
        if (form.closest("fieldset:disabled")) return;
        if (!store(form, false)) return;
        afterPress(pressed.current, () => {
          if (!isWithin()) onClose(false);
        });
      },
    },
  };
}

/**
 * Closing an input moves what stands below it. After a press elsewhere this waits until the click
 * has found its target, and still comes before what the click does.
 */
function afterPress(pressed: boolean, run: () => void) {
  const over = new AbortController();
  const { signal } = over;
  const finish = () => {
    if (signal.aborted) return;
    over.abort();
    run();
  };
  window.addEventListener("click", finish, { capture: true, signal });
  if (!pressed) return void setTimeout(finish);
  for (const type of ["pointerup", "pointercancel"]) {
    window.addEventListener(type, () => setTimeout(finish), { signal });
  }
}
