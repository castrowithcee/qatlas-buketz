"use client";

import { useActionState } from "react";
import { Notice, SubmitButton } from "../../../../../_ui/form";
import { saveTaskAction } from "./actions";
import type { Control, Values } from "./values";

const inputClass =
  "border-line bg-bg w-full min-w-0 rounded-md border px-3 py-2 text-base";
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
  const shown = state?.form ?? { values, base: values, version };
  return (
    // React empties a form after its action. The key fills it with what the action returned.
    <form
      key={state?.attempt ?? 0}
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
      {controls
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
  if (kind === "choices") {
    return (
      <fieldset className="flex flex-col text-sm">
        <legend>{label}</legend>
        {choices.length === 0 && <span className="text-muted">Keine.</span>}
        {choices.map((choice) => (
          <label key={choice.id} className="flex items-center gap-2">
            <input
              type="checkbox"
              name={name}
              value={choice.id}
              defaultChecked={values[name]?.includes(choice.id)}
            />
            <span className="min-w-0 break-words">{choice.name}</span>
          </label>
        ))}
      </fieldset>
    );
  }
  if (kind === "moment") {
    const part = (suffix: string) => values[`${name}.${suffix}`]?.[0] ?? "";
    return (
      <fieldset className="flex flex-col gap-2 text-sm">
        <legend className="mb-1">{label}</legend>
        <div className="flex gap-2">
          <input
            type="date"
            name={`${name}.date`}
            aria-label={`${label}: Datum`}
            defaultValue={part("date")}
            className={inputClass}
          />
          <input
            type="time"
            name={`${name}.time`}
            aria-label={`${label}: Uhrzeit, leer für ganztägig`}
            defaultValue={part("time")}
            className={inputClass}
          />
        </div>
        <input
          name={`${name}.zone`}
          aria-label={`${label}: Zeitzone der Uhrzeit`}
          defaultValue={part("zone")}
          list={ZONES}
          autoComplete="off"
          className={inputClass}
        />
      </fieldset>
    );
  }
  return (
    <label className="flex flex-col gap-1 text-sm">
      <span className="break-words">{label}</span>
      {kind === "choice" ? (
        <select name={name} defaultValue={value} className={inputClass}>
          {!required && <option value="">Leer</option>}
          {choices.map((choice) => (
            <option key={choice.id} value={choice.id}>
              {choice.name}
            </option>
          ))}
        </select>
      ) : kind === "text" ? (
        <textarea
          name={name}
          defaultValue={value}
          rows={name === "description" ? 8 : 2}
          maxLength={maxLength}
          className={inputClass}
        />
      ) : (
        <input
          name={name}
          type={kind === "number" ? "number" : kind === "day" ? "date" : "text"}
          step={kind === "number" ? "any" : undefined}
          defaultValue={value}
          required={required}
          maxLength={maxLength}
          autoComplete="off"
          className={inputClass}
        />
      )}
    </label>
  );
}
