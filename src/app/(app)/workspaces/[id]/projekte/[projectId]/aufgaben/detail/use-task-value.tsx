"use client";

import { useActionState, type FormEvent } from "react";
import { SaveBar } from "@/app/_ui/save-state";
import { useSave, type SaveEntry } from "@/app/_ui/use-save";
import { saveValueAction, type ValueAnswer } from "../actions";
import {
  displayValue,
  valuesOfControl,
  type Control,
  type Values,
} from "../values";
import { saveKey, type EditedTask } from "./edited-task";

/** The outcome of a form that the browser sent without JavaScript. */
function outcome(
  answer: ValueAnswer | null,
  base: Values,
): SaveEntry<Values> | undefined {
  if (!answer) return undefined;
  if (answer.status === "saved") {
    const { value, version } = answer;
    return { value, base: value, state: "confirmed", version };
  }
  const { entered, message, current } = answer;
  return { value: entered, base, state: "failed", message, current };
}

/**
 * One value of a task that is saved on its own. `form` goes to the form of its inputs, `hidden`
 * and `bar` belong into it.
 */
export function useTaskValue(task: EditedTask, control: Control) {
  const { workspaceId, projectId, taskId, version } = task;
  const { name } = control;
  const rendered = valuesOfControl(control, task.values);
  // The browser takes this way before and without JavaScript.
  const [answer, action] = useActionState(saveValueAction, null);
  const save = useSave<Values>({
    key: saveKey(task, name),
    value: rendered,
    version,
    initial: outcome(answer, rendered),
    async send(value, base) {
      const form = new FormData();
      const sent = { workspaceId, projectId, taskId, control: name };
      for (const [key, text] of Object.entries(sent)) form.set(key, text);
      form.set("base", JSON.stringify(base));
      for (const [key, texts] of Object.entries(value)) {
        for (const text of texts) form.append(key, text);
      }
      return saveValueAction(null, form);
    },
  });
  const shown = (values: Values) => displayValue(control, values) ?? "Leer";
  return {
    ...save,
    /** Whether the page shows the outcome of this very form, sent without JavaScript. */
    answered: answer !== null,
    form: {
      action,
      onSubmit(event: FormEvent) {
        event.preventDefault();
        save.save();
      },
    },
    hidden: (
      <>
        <input type="hidden" name="workspaceId" value={workspaceId} />
        <input type="hidden" name="projectId" value={projectId} />
        <input type="hidden" name="taskId" value={taskId} />
        <input type="hidden" name="control" value={name} />
        <input type="hidden" name="base" value={JSON.stringify(save.base)} />
      </>
    ),
    bar: (more: { editor?: boolean; onDiscard?: () => void } = {}) => (
      <SaveBar
        save={save}
        current={save.current && shown(save.current)}
        own={save.current && shown(save.value)}
        {...more}
      />
    ),
  };
}
