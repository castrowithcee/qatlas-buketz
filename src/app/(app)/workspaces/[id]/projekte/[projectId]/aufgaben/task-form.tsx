"use client";

import { useActionState, useState } from "react";
import { loadProjectTitlesAction } from "@/app/_ui/editor/actions";
import { previewsFrom } from "@/app/_ui/editor/links/source";
import { MarkdownField } from "@/app/_ui/editor/markdown-field";
import { mentionsFrom } from "@/app/_ui/editor/mention-search";
import { Notice, SubmitButton } from "@/app/_ui/form";
import { createTaskAction } from "./actions";
import { ControlInput, TimeZones } from "./control-input";
import { labelOf, type Control, type Values } from "./values";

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
      // The button at the end has to get out from behind the bar of the editor.
      className="flex flex-col gap-4 pointer-coarse:pb-16"
    >
      <input type="hidden" name="workspaceId" value={workspaceId} />
      <input type="hidden" name="projectId" value={projectId} />
      <input type="hidden" name="base" value={JSON.stringify(shown.base)} />
      <TimeZones names={timeZones} />
      {controls
        .filter(({ archived }) => !archived)
        .map((control) =>
          control.name === "description" ? (
            <MarkdownField
              key={control.name}
              name={control.name}
              label={labelOf({ ...control, label: "Beschreibung" })}
              defaultValue={shown.values[control.name]?.[0] ?? ""}
              maxLength={control.maxLength!}
              rows={8}
              required={control.required}
              loadTitles={(targets) =>
                loadProjectTitlesAction(projectId, targets)
              }
              previews={previewsFrom("project", projectId)}
              mentions={mentionsFrom("project", projectId)}
            />
          ) : (
            <ControlInput
              key={control.name}
              control={control}
              values={shown.values}
            />
          ),
        )}
      {state && <Notice tone="error">{state.message}</Notice>}
      <SubmitButton busy={pending}>Aufgabe anlegen</SubmitButton>
    </form>
  );
}
