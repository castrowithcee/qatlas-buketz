"use client";

import { useActionState, type FormEvent } from "react";
import { SaveBar } from "@/app/_ui/save-state";
import { noteName } from "@/app/_ui/picked-people";
import { outcomeOf, useSave } from "@/app/_ui/use-save";
import { saveValueAction, type Fill } from "../actions";
import {
  displayValue,
  valuesOfControl,
  type Control,
  type Values,
} from "../values";
import { saveKey, type EditedTask } from "./edited-task";

/**
 * One value of a task that is saved on its own. `form` goes to the form of its inputs, `hidden`
 * and `bar` belong into it. For `pinned` see `useSave`. `onIncomplete` takes over a status that
 * empty required fields keep from the task.
 */
export function useTaskValue(
  task: EditedTask,
  control: Control,
  pinned = false,
  onIncomplete?: (fill: Fill) => void,
) {
  const { workspaceId, projectId, taskId, version } = task;
  const { name } = control;
  const rendered = valuesOfControl(control, task.values);
  // The browser takes this way before and without JavaScript.
  const [answer, action] = useActionState(saveValueAction, null);
  const save = useSave<Values>({
    key: saveKey(task, name),
    value: rendered,
    version,
    pinned,
    initial: outcomeOf(answer, rendered),
    async send(value, base) {
      const form = new FormData();
      const sent = { workspaceId, projectId, taskId, control: name };
      for (const [key, text] of Object.entries(sent)) form.set(key, text);
      form.set("base", JSON.stringify(base));
      for (const [key, texts] of Object.entries(value)) {
        for (const text of texts) form.append(key, text);
      }
      const answer = await saveValueAction(null, form);
      if (answer.status === "refused") answer.people?.forEach(noteName);
      if (answer.status === "refused" && answer.fill && onIncomplete) {
        onIncomplete(answer.fill);
        return { status: "dropped" };
      }
      return answer;
    },
  });
  const shown = (values: Values) => displayValue(control, values) ?? "Leer";
  const told = {
    save,
    current: save.current && shown(save.current),
    own: save.current && shown(save.value),
  };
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
    /** What `SaveBar` needs, for a place that renders it itself. */
    told,
    bar: (more: { editor?: boolean; onDiscard?: () => void } = {}) => (
      <SaveBar {...told} {...more} />
    ),
  };
}
