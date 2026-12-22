"use client";

import { useActionState, useState } from "react";
import { Notice, SubmitButton } from "@/app/_ui/form";
import { createTaskAction } from "./actions";
import { ControlInput, TimeZones } from "./control-input";
import type { Control, Values } from "./values";

/** Creates a task. Works without JavaScript too. */
export function TaskForm({
  workspaceId,
  projectId,
  controls,
  values,
  timeZones,
}: {
  workspaceId: string;
  projectId: string;
  controls: Control[];
  values: Values;
  timeZones: string[];
}) {
  const [state, action, pending] = useActionState(createTaskAction, null);
  // The inputs keep what they started with, so their base must not move either.
  const [initial] = useState(() => ({ values, base: values }));
  const shown = state?.form ?? initial;
  return (
    // React empties a form after its action. The key fills it with what the action returned.
    <form
      key={state?.attempt ?? 0}
      action={action}
      className="flex flex-col gap-4"
    >
      <input type="hidden" name="workspaceId" value={workspaceId} />
      <input type="hidden" name="projectId" value={projectId} />
      <input type="hidden" name="base" value={JSON.stringify(shown.base)} />
      <TimeZones names={timeZones} />
      {controls
        .filter(({ archived }) => !archived)
        .map((control) => (
          <ControlInput
            key={control.name}
            control={control}
            values={shown.values}
          />
        ))}
      {state && <Notice tone="error">{state.message}</Notice>}
      <SubmitButton busy={pending}>Aufgabe anlegen</SubmitButton>
    </form>
  );
}
