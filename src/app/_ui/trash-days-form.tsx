"use client";

import { useActionState, useState, useSyncExternalStore } from "react";
import type { TrashDays } from "@/lib/workspaces/trash-days";
import { Button } from "./button";
import { Select } from "./choice";
import { useDraft } from "./draft";
import { Field, Notice, SubmitButton } from "./form";
import { daysLabel, type TrashFormState } from "./trash-days";

const subscribe = () => () => {};

const DAYS = { label: daysLabel, own: "Eigene Anzahl Tage" };

/** How long something is kept: a few presets, an own number, maybe without end. In days unless `unit` says otherwise. */
export function TrashDaysForm({
  action,
  label,
  presets,
  days,
  version,
  max,
  unlimited,
  warnAbove,
  inline = false,
  unit = DAYS,
}: {
  action: (previous: TrashFormState, form: FormData) => Promise<TrashFormState>;
  label: string;
  presets: number[];
  days: TrashDays;
  version: string;
  /** The most days that can be entered. */
  max: number;
  /** A text names the choice without end. */
  unlimited: boolean | string;
  /** Beyond this many days the consequences are named. */
  warnAbove?: number;
  /** In a row that already names it: choice and button share a line. */
  inline?: boolean;
  /** How a preset reads and what the own number counts. */
  unit?: { label: (value: number) => string; own: string };
}) {
  const [state, send, pending] = useActionState(action, null);
  // Without JavaScript nothing can follow the choice, so everything stays visible.
  const interactive = useSyncExternalStore(
    subscribe,
    () => true,
    () => false,
  );
  const preset = days === "unlimited" || presets.includes(days);
  const { shown, form } = useDraft(
    {
      choice: preset ? String(days) : "own",
      own: preset ? "" : String(days),
      version,
    },
    {
      answer: state,
      unsaved: state?.entered,
      fields: (next) => ({ choice: [next.choice], own: [next.own] }),
    },
  );
  // Input since the last answer of the server.
  const [typed, setTyped] = useState<{
    answer: TrashFormState;
    choice: string;
    own: string;
  } | null>(null);
  const changed = typed !== null && typed.answer === state;
  const picked = changed ? typed : (state?.entered ?? shown);
  const own = picked.choice === "own";
  const chosen = Number(own ? picked.own : picked.choice);
  const warn =
    warnAbove !== undefined &&
    (picked.choice === "unlimited" || chosen > warnAbove);
  const confirm = changed ? undefined : state?.confirm;
  const options = [
    ...presets.map((value) => ({
      id: String(value),
      name: unit.label(value),
    })),
    { id: "own", name: unit.own },
    ...(unlimited
      ? [
          {
            id: "unlimited",
            name: unlimited === true ? "Unbegrenzt" : unlimited,
          },
        ]
      : []),
  ];
  return (
    <form
      {...form}
      action={send}
      onChange={(event) => {
        form.onChange();
        const data = new FormData(event.currentTarget);
        setTyped({
          answer: state,
          choice: String(data.get("choice") ?? ""),
          own: String(data.get("own") ?? ""),
        });
      }}
      className={
        inline ? "flex flex-wrap items-end gap-2" : "flex flex-col gap-3"
      }
    >
      <input type="hidden" name="version" value={shown.version} />
      <div className="min-w-0 flex-1">
        <Select
          label={label}
          hideLabel={inline}
          name="choice"
          options={options}
          defaultValue={shown.choice}
        />
      </div>
      <div className="w-full" hidden={interactive && !own}>
        <Field
          label={unit.own}
          name="own"
          type="number"
          inputMode="numeric"
          min={interactive && own ? 1 : undefined}
          max={interactive && own ? max : undefined}
          defaultValue={shown.own}
          aria-invalid={state?.invalid || undefined}
        />
      </div>
      {warnAbove !== undefined && (
        <div className="w-full" hidden={interactive && !warn}>
          <Notice>
            Mehr als 12 Monate aufzubewahren braucht mehr Speicher, macht die
            Sicherungen größer und hält personenbezogene Daten länger
            gespeichert.
          </Notice>
        </div>
      )}
      {state && !(state.confirm && changed) && (
        <div className="w-full">
          <Notice tone={state.tone}>{state.message}</Notice>
        </div>
      )}
      <div className="flex flex-wrap gap-2">
        {/* First, so that Enter in a field never confirms a deletion. */}
        <SubmitButton busy={pending}>Speichern</SubmitButton>
        {confirm && (
          <Button
            type="submit"
            look="danger"
            name="confirmed"
            value={`${confirm.entries}:${confirm.days}`}
            disabled={pending}
          >
            {confirm.entries > 0
              ? "Speichern und endgültig löschen"
              : "Verkürzung bestätigen"}
          </Button>
        )}
      </div>
    </form>
  );
}
