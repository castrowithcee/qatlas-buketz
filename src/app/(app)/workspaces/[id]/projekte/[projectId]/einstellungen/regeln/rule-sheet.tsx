"use client";

import Link from "next/link";
import { useState } from "react";
import { Check, Select } from "@/app/_ui/choice";
import { FieldInput } from "@/app/_ui/field-input";
import { Field, Notice } from "@/app/_ui/form";
import { FormSheet } from "@/app/_ui/form-sheet";
import { PlacePicker } from "@/app/_ui/place-picker";
import {
  ACTION_TYPES,
  TRIGGER_TYPES,
  type ActionType,
  type TriggerType,
} from "@/lib/automations/rules";
import { placeSettingsPath } from "@/lib/auth/routes";
import { TITLE_MAX_LENGTH } from "@/lib/tasks/rules";
import { saveRuleAction } from "./actions";
import {
  defaultTexts,
  draftOf,
  EMPTIED,
  offeredFields,
  RESPONSIBLE,
  ruleOf,
  type Draft,
  type RuleChoices,
} from "./draft";
import type { RuleItem } from "./rule-data";
import type { RuleField } from "./sentence";

const TRIGGER_LABELS: Record<TriggerType, string> = {
  "task.created": "Aufgabe angelegt",
  "task.status_changed": "Status geändert",
  "task.field_changed": "Feld geändert",
  "task.planned_reached": "Termin erreicht",
  "task.deadline_reached": "Deadline erreicht",
};

const ACTION_LABELS: Record<ActionType, string> = {
  set_field: "Feld setzen",
  create_task: "Aufgabe anlegen",
  notify: "Person benachrichtigen",
  call_webhook: "Webhook auslösen",
};

const FAILED =
  "Das hat nicht geklappt. Prüfe die Verbindung und versuche es erneut.";
const PICK = "Bitte wählen";

const options = <T extends string>(
  ids: readonly T[],
  labels: Record<T, string>,
) => ids.map((id) => ({ id, name: labels[id] }));

/** The value a change has to bring, if it is not to count every one. */
function When({
  field,
  value,
  onChange,
}: {
  field: RuleField;
  value: string;
  onChange: (value: string) => void;
}) {
  const label = field.id === "status" ? "Neuer Status" : "Wert";
  const any = field.id === "status" ? "Jeder Status" : "Jeder Wert";
  const emptied = field.canEmpty ? [{ id: EMPTIED, name: "Geleert" }] : [];
  const { type } = field;
  if (type === "text" || type === "number" || type === "date") {
    return (
      <div className="flex flex-col">
        <Field
          label="Wert (freiwillig)"
          type={type}
          step={type === "number" ? "any" : undefined}
          value={value === EMPTIED ? "" : value}
          disabled={value === EMPTIED}
          autoComplete="off"
          onChange={({ target }) => onChange(target.value)}
        />
        <Check
          checked={value === EMPTIED}
          onChange={({ target }) => onChange(target.checked ? EMPTIED : "")}
        >
          Nur wenn das Feld geleert wird
        </Check>
      </div>
    );
  }
  const values =
    type === null
      ? []
      : type === "checkbox"
        ? [
            { id: "true", name: "Ja" },
            { id: "false", name: "Nein" },
          ]
        : field.options.filter(
            (option) => option.active !== false || option.id === value,
          );
  if (values.length === 0 && emptied.length === 0) return null;
  return (
    <Select
      label={label}
      empty={any}
      options={[...emptied, ...values]}
      value={value}
      onChange={({ target }) => onChange(target.value)}
    />
  );
}

export function RuleSheet({
  workspaceId,
  projectId,
  choices,
  rule,
  current,
  onSaved,
  onClose,
}: {
  workspaceId: string;
  projectId: string;
  choices: RuleChoices;
  /** Missing for a new rule. */
  rule?: RuleItem;
  /** The rule as it is now. */
  current?: RuleItem;
  onSaved: () => void;
  onClose: () => void;
}) {
  const [draft, setDraft] = useState(() => draftOf(choices, projectId, rule));
  const [version, setVersion] = useState(rule?.version ?? 0);
  const [error, setError] = useState<{ message: string; conflict?: boolean }>();
  const set = (next: Partial<Draft>) =>
    setDraft((now) => ({ ...now, ...next }));

  const watchedId =
    draft.on === "task.status_changed" ? "status" : draft.watched;
  const watched =
    draft.on === "task.status_changed" || draft.on === "task.field_changed"
      ? choices.fields.find(({ id }) => id === watchedId)
      : undefined;
  const target = choices.fields.find(({ id }) => id === draft.target);
  const texts = target ? (draft.values[target.id] ?? defaultTexts(target)) : [];
  const noWebhook =
    draft.then === "call_webhook" && choices.webhooks.length === 0;

  async function send() {
    const next = ruleOf(draft, choices.fields);
    if (typeof next === "string") return setError({ message: next });
    const answer = await saveRuleAction(
      projectId,
      rule ? { id: rule.id, version } : null,
      next,
    ).catch(() => ({
      status: "refused" as const,
      message: FAILED,
      version: undefined,
    }));
    if (answer.status === "saved") return onSaved();
    if (answer.version !== undefined) setVersion(answer.version);
    setError({
      message: answer.message,
      conflict: answer.version !== undefined,
    });
  }

  return (
    <FormSheet
      title={rule ? "Regel bearbeiten" : "Regel anlegen"}
      submit={noWebhook ? null : rule ? "Speichern" : "Anlegen"}
      error={
        error?.conflict && current
          ? `${error.message} Jetzt gilt: Wenn ${current.when}, dann ${current.then}. „Speichern“ ersetzt das durch deine Eingaben.`
          : error?.message
      }
      onSend={send}
      onClose={onClose}
    >
      <Select
        label="Wenn"
        options={options(TRIGGER_TYPES, TRIGGER_LABELS)}
        value={draft.on}
        onChange={({ target }) => set({ on: target.value as TriggerType })}
        data-autofocus
      />
      {draft.on === "task.field_changed" && (
        <Select
          label="Feld"
          empty={draft.watched ? undefined : PICK}
          options={offeredFields(choices.fields, "watched")}
          value={draft.watched}
          onChange={({ target }) => set({ watched: target.value })}
        />
      )}
      {watched && (
        <When
          key={watched.id}
          field={watched}
          value={draft.when[watched.id] ?? ""}
          onChange={(value) =>
            set({ when: { ...draft.when, [watched.id]: value } })
          }
        />
      )}
      <Select
        label="Dann"
        options={options(ACTION_TYPES, ACTION_LABELS)}
        value={draft.then}
        onChange={({ target }) => set({ then: target.value as ActionType })}
      />
      {draft.then === "set_field" && (
        <>
          <Select
            label="Feld, das gesetzt wird"
            empty={draft.target ? undefined : PICK}
            options={offeredFields(choices.fields, "settable")}
            value={draft.target}
            onChange={({ target }) => set({ target: target.value })}
          />
          {target?.type && (
            <FieldInput
              key={target.id}
              type={target.type}
              name="value"
              label="Neuer Wert"
              empty={target.canEmpty ? "Kein Wert (leeren)" : PICK}
              options={target.options}
              people={target.options}
              value={
                target.type === "multi_select" ? texts : (texts[0] ?? null)
              }
              onChange={(next) =>
                set({ values: { ...draft.values, [target.id]: next } })
              }
            />
          )}
        </>
      )}
      {draft.then === "create_task" && (
        <>
          <PlacePicker
            label="Projekt"
            name="project"
            empty="Projekt wählen"
            places={choices.projects.map(({ id, name }) => ({
              id,
              name,
              kind: "project",
            }))}
            value={draft.projectId}
            onChange={(projectId) => set({ projectId })}
          />
          <div className="flex flex-col gap-1">
            <Field
              label="Name der Aufgabe"
              value={draft.title}
              maxLength={TITLE_MAX_LENGTH}
              placeholder="Zum Beispiel {Name} prüfen"
              autoComplete="off"
              onChange={({ target }) => set({ title: target.value })}
            />
            <p className="text-muted text-[0.8125rem]">
              {"{Name}"} ist der Titel der auslösenden Aufgabe, {"{Projekt}"}{" "}
              der Name dieses Projekts, {"{Datum}"} der Tag, an dem die Regel
              ausgelöst wurde.
            </p>
          </div>
        </>
      )}
      {draft.then === "notify" && (
        <Select
          label="Person"
          empty={draft.accountId ? undefined : PICK}
          options={[
            { id: RESPONSIBLE, name: "Zuständige Person" },
            ...choices.people,
          ]}
          value={draft.accountId}
          onChange={({ target }) => set({ accountId: target.value })}
        />
      )}
      {draft.then === "call_webhook" &&
        (noWebhook ? (
          <Notice>
            Leg zuerst im Reiter{" "}
            <Link
              href={placeSettingsPath(
                workspaceId,
                { kind: "project", id: projectId },
                "/webhooks",
              )}
              className="underline"
            >
              Webhooks
            </Link>{" "}
            einen Webhook an.
          </Notice>
        ) : (
          <Select
            label="Webhook"
            empty={draft.webhookId ? undefined : PICK}
            options={choices.webhooks}
            value={draft.webhookId}
            onChange={({ target }) => set({ webhookId: target.value })}
          />
        ))}
      <p className="text-muted text-[0.8125rem]">
        Änderungen durch eine Regel lösen keine weitere Regel aus.
      </p>
    </FormSheet>
  );
}
