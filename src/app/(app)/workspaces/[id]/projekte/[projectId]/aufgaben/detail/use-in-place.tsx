"use client";

import { useRef, useState } from "react";
import { flushSync } from "react-dom";
import { Notice } from "@/app/_ui/form";
import { SaveBar, SaveMark } from "@/app/_ui/save-state";
import { useInPlaceForm } from "@/app/_ui/use-in-place-form";
import type { Fill } from "../actions";
import type { Control, Values } from "../values";
import type { EditedTask } from "./edited-task";
import { useTaskValue } from "./use-task-value";

/** Chosen from a menu; everything else is entered. */
export const isChoice = ({ kind }: Control) =>
  kind === "choice" || kind === "choices";

/**
 * One value of a task that opens where it stands and is saved without a button: a choice at once,
 * an input as `useInPlaceForm` says. What the person saw when it opened stays the basis of the change.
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
  const editing = isOpen && !isChoice(control);
  const input = useInPlaceForm<Values>({
    save: value,
    isOpen,
    editing,
    before: seen ?? first,
    isMissing: () =>
      control.required === true && !value.value[control.name]?.[0]?.trim(),
    onClose(byKey) {
      if (onClose) return onClose(byKey);
      // At once, so that what opened it can take the focus again.
      flushSync(() => setSeen(null));
      if (byKey) trigger.current?.focus();
    },
  });

  return {
    value: value.value,
    confirmed: value.confirmed,
    hidden: value.hidden,
    trigger,
    isOpen,
    /** Whether the input stands in the place of the value. */
    editing,
    open() {
      input.begin();
      setSeen({
        task: { ...task, values: { ...task.values, ...value.confirmed } },
        value: value.value,
        unsent: value.unsent,
      });
    },
    /** For a menu, which moves the focus itself. */
    release: () => setSeen(null),
    choose(next: Values) {
      value.edit(next);
      value.save();
    },
    /** For `isPicked` see `useInPlaceForm`. */
    enter: (name: string, texts: string[], isPicked?: boolean) =>
      input.enter({ ...value.value, [name]: texts }, isPicked),
    form: { action: value.form.action, ...input.form },
    mark: (
      <SaveMark
        compact="always"
        state={value.sending ? "saving" : value.state}
      />
    ),
    bar: editing ? (
      input.problem && <Notice tone="error">{input.problem}</Notice>
    ) : (
      <SaveBar {...value.told} trigger={trigger} />
    ),
  };
}
