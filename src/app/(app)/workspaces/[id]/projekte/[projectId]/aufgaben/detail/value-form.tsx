"use client";

import { useRef } from "react";
import { ControlInput } from "../control-input";
import { useFillSheet } from "../fill-sheet";
import type { Control } from "../values";
import type { EditedTask } from "./edited-task";
import { useTaskValue } from "./use-task-value";

/**
 * One value of a task with its own form. A choice is saved at once, except when it was changed with
 * the keyboard: the arrows of a select pass every option on the way. Everything else is saved with
 * its button or Enter.
 */
export function ValueForm({
  task,
  control,
  collapsed,
}: {
  task: EditedTask;
  control: Control;
  /** Hidden, but still there without JavaScript, which could not open it. */
  collapsed: boolean;
}) {
  const fill = useFillSheet();
  const value = useTaskValue(task, control, false, fill.open);
  const byKey = useRef(false);
  const atOnce = control.kind === "choice" || control.kind === "choices";
  return (
    <>
      <form
        {...value.form}
        data-control={control.name}
        onKeyDownCapture={() => {
          byKey.current = control.kind === "choice";
        }}
        onPointerDownCapture={() => {
          byKey.current = false;
        }}
        className={`flex-col gap-2 ${collapsed ? "hidden noscript:flex" : "flex"}`}
      >
        {value.hidden}
        <ControlInput
          control={control}
          values={value.value}
          onChange={(name, texts) => {
            value.edit({ ...value.value, [name]: texts });
            if (atOnce && !byKey.current) value.save();
          }}
        />
        {value.bar()}
        <NoScriptSubmit />
      </form>
      {fill.sheet}
    </>
  );
}

/** For browsers without JavaScript, where nothing else offers to save. */
export function NoScriptSubmit() {
  return (
    <div className="hidden noscript:block">
      <button type="submit" className="underline">
        Speichern
      </button>
    </div>
  );
}
