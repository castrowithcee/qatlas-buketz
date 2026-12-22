"use client";

import { useActionState } from "react";
import { controlClass, Select } from "@/app/_ui/choice";
import { FieldInput } from "@/app/_ui/field-input";
import { useDraft } from "@/app/_ui/draft";
import { Field, Notice, SubmitButton } from "@/app/_ui/form";
import { saveTaskAction } from "./actions";
import { inputNames, type Control, type Values } from "./values";

const ZONES = "time-zones";

/** Creates a task, or changes the one with the id. Works without JavaScript too. */
export function TaskForm({
  workspaceId,
  projectId,
  taskId,
  version,
  controls,
  values,
  timeZones,
}: {
  workspaceId: string;
  projectId: string;
  taskId?: string;
  version?: number;
  controls: Control[];
  values: Values;
  timeZones: string[];
}) {
  const [state, action, pending] = useActionState(saveTaskAction, null);
  // The answer may arrive before the refreshed page does.
  const answered =
    state?.form && version !== undefined && state.form.version > version
      ? state.form
      : { values, base: values, version };
  const { shown, form } = useDraft(
    { controls, ...answered },
    {
      answer: state,
      unsaved:
        state?.tone === "error" && state.form
          ? { controls, ...state.form }
          : null,
      // An input without a value has no entry in values.
      fields: (next) => ({
        ...Object.fromEntries(
          next.controls.flatMap(inputNames).map((name) => [name, []]),
        ),
        ...next.values,
      }),
    },
  );
  return (
    // React empties a form after its action. The key fills it with what the action returned.
    <form
      key={state?.attempt ?? 0}
      {...form}
      action={action}
      className="flex flex-col gap-4"
    >
      <input type="hidden" name="workspaceId" value={workspaceId} />
      <input type="hidden" name="projectId" value={projectId} />
      {taskId && <input type="hidden" name="taskId" value={taskId} />}
      {taskId && <input type="hidden" name="version" value={shown.version} />}
      <input type="hidden" name="base" value={JSON.stringify(shown.base)} />
      <datalist id={ZONES}>
        {timeZones.map((zone) => (
          <option key={zone} value={zone} />
        ))}
      </datalist>
      {shown.controls
        .filter(({ archived }) => !archived)
        .map((control) => (
          <ControlInput
            key={control.name}
            control={control}
            values={shown.values}
          />
        ))}
      {state && (
        <div className="flex flex-col gap-2">
          <Notice tone={state.tone}>{state.message}</Notice>
          {state.reload && (
            // A full load on purpose: it drops what was entered.
            <a href="" className="flex items-center text-sm underline">
              Eingaben verwerfen und neu laden
            </a>
          )}
        </div>
      )}
      <SubmitButton busy={pending}>
        {taskId ? "Speichern" : "Aufgabe anlegen"}
      </SubmitButton>
    </form>
  );
}

function ControlInput({
  control,
  values,
}: {
  control: Control;
  values: Values;
}) {
  const { name, label, kind, choices = [], required, maxLength } = control;
  const value = values[name]?.[0] ?? "";
  if (kind === "moment") {
    const part = (suffix: string) => values[`${name}.${suffix}`]?.[0] ?? "";
    return (
      <fieldset className="flex min-w-0 flex-col gap-2 text-sm">
        <legend className="mb-1 break-words">{label}</legend>
        <div className="flex flex-wrap gap-2">
          <input
            type="date"
            name={`${name}.date`}
            aria-label={`${label}: Datum`}
            defaultValue={part("date")}
            className={`${controlClass} flex-1 basis-32`}
          />
          <input
            type="time"
            name={`${name}.time`}
            aria-label={`${label}: Uhrzeit, leer für ganztägig`}
            defaultValue={part("time")}
            className={`${controlClass} flex-1 basis-32`}
          />
        </div>
        <input
          name={`${name}.zone`}
          aria-label={`${label}: Zeitzone der Uhrzeit`}
          defaultValue={part("zone")}
          list={ZONES}
          autoComplete="off"
          className={controlClass}
        />
      </fieldset>
    );
  }
  if (kind === "line") {
    return (
      <Field
        label={label}
        name={name}
        defaultValue={value}
        required={required}
        maxLength={maxLength}
        autoComplete="off"
      />
    );
  }
  // Without an empty entry.
  if (kind === "choice" && required) {
    return (
      <Select
        label={label}
        name={name}
        options={choices}
        defaultValue={value}
      />
    );
  }
  const type =
    control.field?.type ??
    (kind === "choices"
      ? "multi_select"
      : kind === "choice"
        ? "single_select"
        : "text");
  return (
    <FieldInput
      type={type}
      name={name}
      label={label}
      value={type === "multi_select" ? (values[name] ?? []) : value}
      options={choices}
      people={choices}
      empty="Leer"
      rows={name === "description" ? 8 : 2}
      maxLength={maxLength}
    />
  );
}
