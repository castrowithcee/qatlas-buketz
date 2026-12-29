"use client";

import {
  useEffect,
  useRef,
  useState,
  type FocusEvent,
  type FormEvent,
  type KeyboardEvent,
} from "react";
import { flushSync } from "react-dom";
import { isUnreadable } from "@/app/_ui/carrier";
import { Notice } from "@/app/_ui/form";
import { SaveBar, SaveMark } from "@/app/_ui/save-state";
import type { Fill } from "../actions";
import type { Control, Values } from "../values";
import type { EditedTask } from "./edited-task";
import { useTaskValue } from "./use-task-value";

/** Chosen from a menu; everything else is entered. */
export const isChoice = ({ kind }: Control) =>
  kind === "choice" || kind === "choices";

/**
 * One value of a task that opens where it stands and is saved without a button: a choice at once,
 * an input on Enter and once the focus leaves all of its parts. What the person saw when it opened
 * stays the basis of the change. Escape takes back what was entered since then.
 *
 * With `onClose` it is only there while it is open, and `task` is what the person saw then.
 */
export function useInPlace(
  task: EditedTask,
  control: Control,
  onIncomplete?: (fill: Fill) => void,
  /** `byKey`: the focus belongs back to what opened it. */
  onClose?: (byKey: boolean) => void,
) {
  const trigger = useRef<HTMLButtonElement>(null);
  const [seen, setSeen] = useState<{
    task: EditedTask;
    value: Values;
    unsent: boolean;
  } | null>(null);
  const isOpen = seen !== null || onClose !== undefined;
  const value = useTaskValue(seen?.task ?? task, control, isOpen, onIncomplete);
  const [first] = useState({ value: value.value, unsent: value.unsent });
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

  function open() {
    edited.current = false;
    setInvalid(false);
    setSeen({
      task: { ...task, values: { ...task.values, ...value.confirmed } },
      value: value.value,
      unsent: value.unsent,
    });
  }
  function close() {
    if (onClose) return onClose(true);
    // At once, so that what opened it can take the focus again.
    flushSync(() => setSeen(null));
    trigger.current?.focus();
  }
  function takeBack() {
    if (!edited.current) return;
    const before = seen ?? first;
    if (before.unsent) value.edit(before.value);
    else value.discard();
  }

  /** False when the browser cannot read what is entered: the input then stays as it is. */
  function store(form: HTMLFormElement, always: boolean) {
    const isEmpty = !value.value[control.name]?.[0]?.trim();
    const hasUnread = [...form.elements].some(
      (one) => one instanceof HTMLInputElement && isUnreadable(one),
    );
    if (control.required && isEmpty && !hasUnread) {
      takeBack();
      return true;
    }
    const valid = form.checkValidity();
    setInvalid(!valid);
    if (valid && (always || edited.current)) value.save();
    return valid;
  }

  const editing = isOpen && !isChoice(control);
  const problem = invalid
    ? "Diese Eingabe ist unvollständig oder ungültig. Sie ist nicht gespeichert."
    : value.message;
  return {
    value: value.value,
    confirmed: value.confirmed,
    hidden: value.hidden,
    trigger,
    isOpen,
    /** Whether the input stands in the place of the value. */
    editing,
    open,
    /** For a menu, which moves the focus itself. */
    release: () => setSeen(null),
    choose(next: Values) {
      value.edit(next);
      value.save();
    },
    /** `isPicked`: complete by itself, so that it is saved at once. */
    enter(name: string, texts: string[], isPicked = false) {
      edited.current = !isPicked;
      setInvalid(false);
      value.edit({ ...value.value, [name]: texts });
      if (isPicked) value.save();
    },
    form: {
      action: value.form.action,
      onSubmit(event: FormEvent<HTMLFormElement>) {
        event.preventDefault();
        if (!editing) value.save();
        else if (store(event.currentTarget, true)) close();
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
          close();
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
        // Deleted by somebody else: the input waits for the task to come back.
        if (form.closest("fieldset:disabled")) return;
        if (!store(form, false)) return;
        afterPress(pressed.current, () => {
          if (isWithin()) return;
          if (onClose) onClose(false);
          else flushSync(() => setSeen(null));
        });
      },
    },
    mark: (
      <SaveMark
        compact="always"
        state={value.sending ? "saving" : value.state}
      />
    ),
    bar: editing ? (
      problem && <Notice tone="error">{problem}</Notice>
    ) : (
      <SaveBar {...value.told} trigger={trigger} />
    ),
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
