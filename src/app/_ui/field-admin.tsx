"use client";

import {
  startTransition,
  useActionState,
  useId,
  useState,
  type ComponentProps,
  type ReactNode,
} from "react";
import { ENTRY_NAME_MAX_LENGTH, type Color } from "@/lib/catalogs/rules";
import { FIELD_TYPES, type FieldType } from "@/lib/fields/value";
import { TEAMSPACE_DESCRIPTION_MAX_LENGTH } from "@/lib/teamspaces/rules";
import { Button } from "./button";
import { Select } from "./choice";
import { ColorDot, ColorSelect } from "./color";
import { useDraft } from "./draft";
import { FIELD_TYPE_LABELS } from "./field-type-labels";
import { Field, Notice, TextArea } from "./form";

/** Creating, changing and keeping the options of fields, for whatever server actions the page passes. */

export type FieldFormState = {
  tone: "info" | "error";
  message: string;
  /** Counts the answers, so that the inputs are filled anew after each. */
  attempt: number;
  /** What was entered and not accepted. */
  form?: {
    name?: string;
    description?: string;
    color?: Color;
    type?: FieldType;
  };
} | null;

export type FieldFormAction = (
  previous: FieldFormState,
  form: FormData,
) => Promise<FieldFormState>;

/** Names the page needs to find the object again, sent along as hidden inputs. */
type Hidden = Record<string, string>;

export function HiddenInputs({ values }: { values: Hidden }) {
  return Object.entries(values).map(([name, value]) => (
    <input key={name} type="hidden" name={name} value={value} />
  ));
}

/**
 * Submit button that stays focusable while it cannot act: a disabled one would drop the focus
 * during the request and at either end of the order.
 */
export function ActionButton({
  blocked,
  className = "",
  ...button
}: { blocked: boolean } & ComponentProps<typeof Button>) {
  return (
    <Button
      type="submit"
      aria-disabled={blocked}
      className={`aria-disabled:opacity-60 ${className}`}
      {...button}
      onClick={(event) => {
        if (blocked) event.preventDefault();
      }}
    />
  );
}

function DescriptionInput({ value }: { value?: string }) {
  const hint = useId();
  return (
    <div className="flex flex-col gap-1">
      <TextArea
        label="Beschreibung"
        name="description"
        rows={3}
        defaultValue={value}
        maxLength={TEAMSPACE_DESCRIPTION_MAX_LENGTH}
        aria-describedby={hint}
      />
      <p id={hint} className="text-muted text-sm">
        Sie erscheint in Tabellen am Spaltentitel.
      </p>
    </div>
  );
}

export function CreateFieldForm({
  action: createAction,
  hidden,
}: {
  action: FieldFormAction;
  hidden: Hidden;
}) {
  const [state, action, pending] = useActionState(createAction, null);
  return (
    <form action={action} className="flex flex-col gap-3">
      <HiddenInputs values={hidden} />
      <Field
        label="Name"
        name="name"
        defaultValue={state?.form?.name}
        autoComplete="off"
        required
        maxLength={ENTRY_NAME_MAX_LENGTH}
      />
      <DescriptionInput value={state?.form?.description} />
      {/* React does not move the default of a mounted select, so a new one takes its place. */}
      <Select
        key={state?.attempt ?? 0}
        label="Typ"
        name="type"
        defaultValue={state?.form?.type}
        options={FIELD_TYPES.map((id) => ({
          id,
          name: FIELD_TYPE_LABELS[id],
        }))}
      />
      <p className="text-muted text-sm">
        Den Typ änderst du später nur durch Umwandeln, ein Personenfeld gar
        nicht.
      </p>
      {state && <Notice tone={state.tone}>{state.message}</Notice>}
      <ActionButton look="primary" blocked={pending}>
        Feld anlegen
      </ActionButton>
    </form>
  );
}

/** Rename, describe, archive and bring back one field. */
export function ChangeFieldForm({
  action: changeAction,
  hidden,
  field,
}: {
  action: FieldFormAction;
  hidden: Hidden;
  field: {
    id: string;
    name: string;
    description: string;
    archived: boolean;
    version: number;
  };
}) {
  const [state, action, pending] = useActionState(changeAction, null);
  const hint = useId();
  // `base…` is what the server holds, the others what the inputs show.
  const latest = {
    version: field.version,
    baseName: field.name,
    baseDescription: field.description,
    name: field.name,
    description: field.description,
  };
  const entered = state?.form;
  const { shown, form } = useDraft(latest, {
    answer: state,
    unsaved: entered && {
      ...latest,
      name: entered.name ?? field.name,
      description: entered.description ?? field.description,
    },
    fields: (next) => ({
      name: [next.name],
      description: [next.description],
    }),
  });
  return (
    <form {...form} action={action} className="flex flex-col gap-2">
      <HiddenInputs
        values={{
          ...hidden,
          fieldId: field.id,
          version: String(shown.version),
          baseName: shown.baseName,
          baseDescription: shown.baseDescription,
        }}
      />
      <Field
        label="Name"
        name="name"
        defaultValue={shown.name}
        autoComplete="off"
        required
        maxLength={ENTRY_NAME_MAX_LENGTH}
      />
      <DescriptionInput value={shown.description} />
      {!field.archived && (
        <p id={hint} className="text-muted text-sm">
          Beim Archivieren bleiben vorhandene Werte erhalten.
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        {/* First, so that Enter in the name field saves. */}
        <ActionButton
          name="intent"
          value="save"
          blocked={pending}
          aria-label={`Speichern: ${field.name}`}
          className="text-sm"
        >
          Speichern
        </ActionButton>
        <ActionButton
          name="intent"
          value={field.archived ? "restore" : "archive"}
          blocked={pending}
          aria-label={`${field.archived ? "Zurückholen" : "Archivieren"}: ${field.name}`}
          aria-describedby={field.archived ? undefined : hint}
          className="text-sm"
          formNoValidate
        >
          {field.archived ? "Zurückholen" : "Archivieren"}
        </ActionButton>
      </div>
      {state && <Notice tone={state.tone}>{state.message}</Notice>}
    </form>
  );
}

type Option = {
  id: string;
  name: string;
  color: Color;
  active: boolean;
  version: number;
};

/**
 * The options of a choice field: add, rename, recolor, order and (de)activate. The change action
 * reads `intent` (save, up, down, move, activate, deactivate).
 */
export function FieldOptions({
  fieldName,
  options,
  hidden,
  createAction,
  changeAction,
}: {
  fieldName: string;
  options: Option[];
  hidden: Hidden;
  createAction: FieldFormAction;
  changeAction: FieldFormAction;
}) {
  const [moved, move] = useActionState(changeAction, null);
  const [dragged, setDragged] = useState<string | null>(null);

  function drop(target: number) {
    const from = options.findIndex((option) => option.id === dragged);
    setDragged(null);
    if (from < 0 || from === target) return;
    const option = options[from]!;
    const form = new FormData();
    for (const [name, value] of Object.entries(hidden)) form.set(name, value);
    form.set("optionId", option.id);
    form.set("version", String(option.version));
    form.set("intent", "move");
    // Behind the target when moving down, otherwise in front of it.
    form.set(
      "after",
      from < target ? options[target]!.id : (options[target - 1]?.id ?? ""),
    );
    startTransition(() => move(form));
  }

  return (
    <div className="flex flex-col gap-3">
      <h3 className="text-sm font-semibold">Optionen</h3>
      {options.length === 0 ? (
        <p className="text-muted text-sm">Noch keine.</p>
      ) : (
        <ul
          aria-label={`Optionen: ${fieldName}`}
          className="divide-line border-line rounded-box divide-y border"
        >
          {options.map((option, index) => (
            <li
              key={option.id}
              onDragOver={(event) => {
                if (dragged) event.preventDefault();
              }}
              onDrop={(event) => {
                event.preventDefault();
                drop(index);
              }}
              className="p-2"
            >
              <OptionForm
                handle={
                  // Only for pointers; the arrow buttons do the same.
                  <span
                    aria-hidden="true"
                    title="Zum Ordnen ziehen"
                    draggable
                    onDragStart={(event) => {
                      event.dataTransfer.setData("text/plain", option.name);
                      event.dataTransfer.setDragImage(
                        event.currentTarget.closest("li")!,
                        0,
                        0,
                      );
                      setDragged(option.id);
                    }}
                    onDragEnd={() => setDragged(null)}
                    className="text-muted min-h-target flex w-4 shrink-0 cursor-grab items-center justify-center select-none"
                  >
                    ⠿
                  </span>
                }
                option={option}
                hidden={hidden}
                action={changeAction}
                upAfter={
                  index === 0 ? undefined : (options[index - 2]?.id ?? null)
                }
                downAfter={options[index + 1]?.id}
              />
            </li>
          ))}
        </ul>
      )}
      {moved && <Notice tone={moved.tone}>{moved.message}</Notice>}
      <CreateOptionForm hidden={hidden} action={createAction} />
    </div>
  );
}

function OptionForm({
  handle,
  option,
  hidden,
  action: changeAction,
  upAfter,
  downAfter,
}: {
  handle: ReactNode;
  option: Option;
  hidden: Hidden;
  action: FieldFormAction;
  /** Where the buttons move the option: behind this one, null is the front, undefined nowhere. */
  upAfter: string | null | undefined;
  downAfter: string | undefined;
}) {
  const [state, action, pending] = useActionState(changeAction, null);
  const latest = {
    version: option.version,
    baseName: option.name,
    baseColor: option.color,
    name: option.name,
    color: option.color,
  };
  const entered = state?.form;
  const { shown, form } = useDraft(latest, {
    answer: state,
    // Only what was changed: the rest follows the current state.
    unsaved: entered && {
      ...latest,
      name: entered.name ?? option.name,
      color: entered.color ?? option.color,
    },
    fields: (next) => ({ name: [next.name], color: [next.color] }),
  });
  const button = (
    intent: string,
    text: string,
    label = text,
    blocked = false,
  ) => (
    <ActionButton
      name="intent"
      value={intent}
      blocked={pending || blocked}
      aria-label={`${label}: ${option.name}`}
      className="text-sm"
      formNoValidate={intent !== "save"}
    >
      {text}
    </ActionButton>
  );
  return (
    <form {...form} action={action} className="flex min-w-0 flex-col gap-2">
      <HiddenInputs
        values={{
          ...hidden,
          optionId: option.id,
          version: String(shown.version),
          baseName: shown.baseName,
          baseColor: shown.baseColor,
          upAfter: upAfter ?? "",
          downAfter: downAfter ?? "",
        }}
      />
      <div className="min-h-target flex items-center gap-2">
        {handle}
        {/* The state wraps below the name instead of squeezing it. */}
        <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2">
          <span className="flex min-w-0 items-center gap-2">
            <ColorDot color={option.color} />
            <span className="min-w-0 wrap-anywhere">{option.name}</span>
          </span>
          {!option.active && (
            <span className="text-muted ml-auto text-sm">deaktiviert</span>
          )}
        </div>
      </div>
      {/* The arrows come after the details, so that Enter in the name field saves. */}
      <div className="flex flex-wrap items-start gap-2">
        <details className="min-w-0 flex-1 basis-28 open:basis-full">
          <summary className="min-h-target flex cursor-pointer items-center text-sm underline">
            Bearbeiten
          </summary>
          <div className="flex flex-col gap-2">
            <Field
              label="Name"
              name="name"
              defaultValue={shown.name}
              autoComplete="off"
              required
              maxLength={ENTRY_NAME_MAX_LENGTH}
            />
            <ColorSelect key={state?.attempt ?? 0} value={shown.color} />
            <div className="flex flex-wrap gap-2">
              {button("save", "Speichern")}
              {option.active
                ? button("deactivate", "Deaktivieren")
                : button("activate", "Reaktivieren")}
            </div>
          </div>
        </details>
        <div className="flex gap-2">
          {button("up", "↑", "Nach oben", upAfter === undefined)}
          {button("down", "↓", "Nach unten", downAfter === undefined)}
        </div>
      </div>
      {state && <Notice tone={state.tone}>{state.message}</Notice>}
    </form>
  );
}

function CreateOptionForm({
  hidden,
  action: createAction,
}: {
  hidden: Hidden;
  action: FieldFormAction;
}) {
  const [state, action, pending] = useActionState(createAction, null);
  return (
    <form action={action} className="flex flex-col gap-2">
      <HiddenInputs values={hidden} />
      <Field
        label="Neue Option"
        name="name"
        defaultValue={state?.form?.name}
        autoComplete="off"
        required
        maxLength={ENTRY_NAME_MAX_LENGTH}
      />
      <ColorSelect key={state?.attempt ?? 0} value={state?.form?.color} />
      {state && <Notice tone={state.tone}>{state.message}</Notice>}
      <ActionButton blocked={pending}>Option anlegen</ActionButton>
    </form>
  );
}
