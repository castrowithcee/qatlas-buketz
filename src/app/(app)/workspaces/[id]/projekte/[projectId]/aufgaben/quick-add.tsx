"use client";

import Link from "next/link";
import { useActionState } from "react";
import { taskPath } from "@/lib/auth/routes";
import { controlClass, Select } from "@/app/_ui/choice";
import { FieldInput } from "@/app/_ui/field-input";
import { Field, Notice, SubmitButton } from "@/app/_ui/form";
import { quickAddAction } from "./actions";
import type { Presets } from "./presets";
import type { Choice, QuickAddOptions } from "./values";

/**
 * Adds a task by its title; afterwards the empty field is ready for the next one. Works without
 * JavaScript too.
 */
export function QuickAdd({
  workspaceId,
  projectId,
  options,
  section,
  sections,
  status,
  add = quickAddAction,
  title = "",
  presets = {},
  autoFocus,
  onOpenTask,
}: {
  workspaceId: string;
  projectId: string;
  options: QuickAddOptions;
  /** The section the task goes into, null for none. Ignored with `sections`. */
  section?: string | null;
  /** Lets the section be chosen. */
  sections?: Choice[];
  /** The status the task gets; without it the default one. */
  status?: string;
  /** The server action that adds the task. */
  add?: typeof quickAddAction;
  /** What the title starts with. */
  title?: string;
  /** What the task gets where nothing else is entered, section and status included. */
  presets?: Presets;
  /** Takes the focus when the surrounding sheet opens. */
  autoFocus?: boolean;
  /** Closes the surrounding sheet, which would otherwise cover the opened task. */
  onOpenTask?: () => void;
}) {
  const [state, action, pending] = useActionState(add, null);
  const values =
    state?.values ??
    Object.fromEntries(
      Object.entries(presets).map(([name, one]) => [name, [one]]),
    );
  const value = (name: string) => values[name]?.[0] ?? "";
  const asked = [
    "section",
    "priority",
    ...(options.assignees.length > 0 ? ["assignee"] : []),
    ...options.required.map(({ name }) => name),
  ];
  return (
    <div className="flex flex-col gap-2">
      {/* React empties a form after its action. The key fills it with what the action returned. */}
      <form
        key={state?.attempt ?? 0}
        action={action}
        className="flex flex-col gap-2"
      >
        <input type="hidden" name="workspaceId" value={workspaceId} />
        <input type="hidden" name="projectId" value={projectId} />
        {!sections && (
          <input
            type="hidden"
            name="section"
            value={section ?? presets.section ?? ""}
          />
        )}
        {status && <input type="hidden" name="status" value={status} />}
        {Object.entries(presets).map(
          ([name, one]) =>
            !asked.includes(name) && (
              <input key={name} type="hidden" name={name} value={one} />
            ),
        )}
        <Field
          label="Titel"
          name="title"
          required
          autoComplete="off"
          defaultValue={state ? value("title") : title}
          readOnly={pending}
          autoFocus={state !== null}
          data-autofocus={autoFocus || undefined}
        />
        {options.required.map((control) => (
          <FieldInput
            key={control.name}
            type={control.field!.type}
            name={control.name}
            label={`${control.label} (Pflichtfeld)`}
            value={
              control.kind === "choices"
                ? (values[control.name] ?? [])
                : value(control.name)
            }
            options={control.choices}
            people={control.choices}
            empty="Bitte wählen"
            required
          />
        ))}
        <details open={state?.tone === "error" || undefined}>
          <summary className="min-h-target flex cursor-pointer items-center text-sm underline">
            Weitere Angaben
          </summary>
          <div className="flex flex-col gap-2">
            {sections && sections.length > 0 && (
              <Select
                label="Abschnitt"
                name="section"
                options={sections}
                empty="Ohne Abschnitt"
                defaultValue={value("section")}
              />
            )}
            {options.assignees.length > 0 && (
              <Select
                label="Zuständig"
                name="assignee"
                options={options.assignees}
                empty="Niemand"
                defaultValue={value("assignee")}
              />
            )}
            <label className="flex min-w-0 flex-col gap-1 text-sm">
              Deadline
              <input
                type="date"
                name="deadline.date"
                defaultValue={value("deadline.date")}
                className={controlClass}
              />
            </label>
            <Select
              label="Priorität"
              name="priority"
              options={options.priorities}
              defaultValue={value("priority") || "none"}
            />
          </div>
        </details>
        <SubmitButton busy={pending}>Anlegen</SubmitButton>
      </form>
      {state && (
        <Notice tone={state.tone}>
          {state.message}{" "}
          {state.taskId && (
            <Link
              href={taskPath(workspaceId, projectId, state.taskId)}
              onClick={(event) => {
                if (event.metaKey || event.ctrlKey || event.shiftKey) return;
                onOpenTask?.();
              }}
              className="underline"
            >
              Aufgabe öffnen
            </Link>
          )}
        </Notice>
      )}
    </div>
  );
}
