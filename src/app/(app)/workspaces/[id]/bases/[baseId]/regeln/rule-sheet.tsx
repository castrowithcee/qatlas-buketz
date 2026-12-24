"use client";

import Link from "next/link";
import { useState } from "react";
import { Select } from "@/app/_ui/choice";
import { FieldInput } from "@/app/_ui/field-input";
import { Field, Notice } from "@/app/_ui/form";
import { FormSheet } from "@/app/_ui/form-sheet";
import { PlacePicker } from "@/app/_ui/place-picker";
import { EMPTIED, WhenValue } from "@/app/_ui/rules/when-value";
import { baseFieldsPath, placeSettingsPath } from "@/lib/auth/routes";
import { BASE_TRIGGER_TYPES } from "@/lib/automations/base-rules";
import { TITLE_MAX_LENGTH } from "@/lib/tasks/rules";
import { saveRuleAction } from "./actions";
import {
  ANY,
  comparisonsOf,
  defaultTexts,
  draftOf,
  offeredFields,
  ruleOf,
  type BaseActionType,
  type Condition,
  type Draft,
  type RuleChoices,
  type TriggerKind,
} from "./draft";
import type { RuleItem } from "./rule-data";
import { COMPARISON_LABELS, DAY_LABELS, type RuleField } from "./sentence";

const TRIGGER_LABELS: Record<TriggerKind, string> = {
  "entry.created": "Neuer Eintrag",
  "entry.field_changed": "Feld geändert",
  "entry.choice_changed": "Auswahl gewechselt",
  "entry.date_reached": "Datum erreicht",
  "entry.button_pressed": "Knopf gedrückt",
};
const ACTION_LABELS: Record<BaseActionType, string> = {
  set_field: "Feld im Eintrag setzen",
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

/** Which new value of the field counts, as for "unter 12". */
function FieldCondition({
  field,
  condition,
  onChange,
}: {
  field: RuleField;
  condition: Condition;
  onChange: (condition: Condition) => void;
}) {
  const comparisons = comparisonsOf(field);
  if (comparisons.length === 0) return null;
  const labels = field.type === "date" ? DAY_LABELS : COMPARISON_LABELS;
  const { comparison, value } = condition;
  return (
    <>
      <Select
        label="Bedingung"
        empty="Jede Änderung"
        options={[
          ...options(comparisons, labels),
          ...(field.canEmpty ? [{ id: EMPTIED, name: "geleert" }] : []),
        ]}
        value={comparison}
        onChange={({ target }) =>
          onChange({
            comparison: target.value as Condition["comparison"],
            value,
          })
        }
      />
      {comparison !== "" && comparison !== EMPTIED && (
        <FieldInput
          type={field.type!}
          name="when"
          label="Wert"
          empty={PICK}
          options={field.options}
          people={field.options}
          value={
            field.type === "multi_select"
              ? value
                ? [value]
                : []
              : value || null
          }
          onChange={(texts) =>
            // Of several values the rule waits for a single one.
            onChange({ comparison, value: texts.at(-1) ?? "" })
          }
        />
      )}
    </>
  );
}

export function RuleSheet({
  workspaceId,
  baseId,
  choices,
  button,
  rule,
  current,
  onSaved,
  onClose,
}: {
  workspaceId: string;
  baseId: string;
  choices: RuleChoices;
  /** The button a new rule was asked for. */
  button?: { tableId: string; fieldId: string };
  /** Missing for a new rule. */
  rule?: RuleItem;
  /** The rule as it is now. */
  current?: RuleItem;
  onSaved: () => void;
  onClose: () => void;
}) {
  const [draft, setDraft] = useState(() => draftOf(choices, rule, button));
  const [version, setVersion] = useState(rule?.version ?? 0);
  const [error, setError] = useState<{
    message: string;
    conflict?: boolean;
    part?: "trigger" | "action";
  }>();
  const set = (next: Partial<Draft>) => {
    setError((now) => (now?.conflict ? now : undefined));
    setDraft((now) => ({ ...now, ...next }));
  };

  const { tableId, on } = draft;
  const use =
    on === "entry.button_pressed"
      ? "button"
      : on === "entry.date_reached"
        ? "dated"
        : on === "entry.choice_changed"
          ? "choice"
          : on === "entry.field_changed"
            ? "watched"
            : null;
  const triggerFields = use
    ? offeredFields(choices, tableId, use, rule?.id)
    : [];
  const watched = triggerFields.find(({ id }) => id === draft.fieldId);
  const settable = offeredFields(choices, tableId, "settable");
  const target = settable.find(({ id }) => id === draft.target);
  const texts = target ? (draft.values[target.id] ?? defaultTexts(target)) : [];
  const condition = (watched && draft.when[watched.id]) || ANY;
  const noButton = on === "entry.button_pressed" && triggerFields.length === 0;
  const noWebhook =
    draft.then === "call_webhook" && choices.webhooks.length === 0;
  const setCondition = (next: Condition) =>
    set({ when: { ...draft.when, [watched!.id]: next } });

  async function send() {
    const next = ruleOf(draft, choices, rule?.id);
    if ("part" in next) return setError(next);
    const answer = await saveRuleAction(
      baseId,
      rule ? { id: rule.id, version } : null,
      next,
    ).catch(() => ({
      status: "refused" as const,
      message: FAILED,
      version: undefined,
      part: undefined,
    }));
    if (answer.status === "saved") return onSaved();
    if (answer.version !== undefined) setVersion(answer.version);
    setError({
      message: answer.message,
      conflict: answer.version !== undefined,
      part: answer.part,
    });
  }

  const at = (part: "trigger" | "action") =>
    error?.part === part && <Notice tone="error">{error.message}</Notice>;
  return (
    <FormSheet
      title={rule ? "Regel bearbeiten" : "Regel anlegen"}
      submit={noButton || noWebhook ? null : rule ? "Speichern" : "Anlegen"}
      error={
        error?.part
          ? undefined
          : error?.conflict && current
            ? `${error.message} Jetzt gilt: Wenn ${current.when}, dann ${current.then}. „Speichern“ ersetzt das durch deine Eingaben.`
            : error?.message
      }
      onSend={send}
      onClose={onClose}
    >
      <p className="text-muted text-[0.8125rem]">
        Eine Regel handelt mit den Rechten der Person, die sie zuletzt geändert
        hat.
      </p>
      <Select
        label="Tabelle"
        options={choices.tables}
        value={tableId}
        onChange={({ target }) =>
          set({
            tableId: target.value,
            fieldId: "",
            target: "",
            recipient: "",
          })
        }
        data-autofocus
      />
      <Select
        label="Wenn"
        options={options(BASE_TRIGGER_TYPES, TRIGGER_LABELS)}
        value={on}
        onChange={({ target }) =>
          set({ on: target.value as TriggerKind, fieldId: "" })
        }
      />
      {use &&
        (noButton ? (
          <Notice>
            Lege zuerst unter{" "}
            <Link
              href={baseFieldsPath(workspaceId, baseId, tableId)}
              className="underline"
            >
              Felder
            </Link>{" "}
            ein Feld vom Typ Knopf an, das noch keine Regel hat.
          </Notice>
        ) : (
          <Select
            label={on === "entry.button_pressed" ? "Knopf" : "Feld"}
            empty={watched ? undefined : PICK}
            options={triggerFields.map((field) => ({
              id: field.id,
              name: field.name,
            }))}
            value={watched?.id ?? ""}
            onChange={({ target }) => set({ fieldId: target.value })}
          />
        ))}
      {watched && on === "entry.field_changed" && (
        <FieldCondition
          key={watched.id}
          field={watched}
          condition={condition}
          onChange={setCondition}
        />
      )}
      {watched && on === "entry.choice_changed" && (
        <WhenValue
          key={watched.id}
          type={watched.type}
          options={watched.options}
          canEmpty={watched.canEmpty}
          label="Neuer Wert"
          value={condition.comparison === EMPTIED ? EMPTIED : condition.value}
          onChange={(value) =>
            setCondition(
              value === EMPTIED
                ? { comparison: EMPTIED, value: "" }
                : { comparison: value ? "eq" : "", value },
            )
          }
        />
      )}
      {at("trigger")}
      <Select
        label="Dann"
        options={options(
          Object.keys(ACTION_LABELS) as BaseActionType[],
          ACTION_LABELS,
        )}
        value={draft.then}
        onChange={({ target }) => set({ then: target.value as BaseActionType })}
      />
      {draft.then === "set_field" && (
        <>
          <Select
            label="Feld, das gesetzt wird"
            empty={target ? undefined : PICK}
            options={settable.map(({ id, name }) => ({ id, name }))}
            value={target?.id ?? ""}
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
              placeholder="Zum Beispiel {Name} nachbestellen"
              autoComplete="off"
              onChange={({ target }) => set({ title: target.value })}
            />
            <p className="text-muted text-[0.8125rem]">
              {"{Name}"} ist der Name des auslösenden Eintrags, {"{Tabelle}"}{" "}
              seine Tabelle, {"{Base}"} diese Base, {"{Datum}"} der Tag, an dem
              die Regel ausgelöst wurde.
            </p>
          </div>
        </>
      )}
      {draft.then === "notify" && (
        <Select
          label="Person"
          empty={draft.recipient ? undefined : PICK}
          options={[
            ...offeredFields(choices, tableId, "person").map((field) => ({
              id: `field:${field.id}`,
              name: `Person aus „${field.name}“`,
            })),
            ...choices.people.map(({ id, name }) => ({
              id: `account:${id}`,
              name,
            })),
          ]}
          value={draft.recipient}
          onChange={({ target }) => set({ recipient: target.value })}
        />
      )}
      {draft.then === "call_webhook" &&
        (noWebhook ? (
          <Notice>
            Lege zuerst unter{" "}
            <Link
              href={placeSettingsPath(
                workspaceId,
                { kind: "base", id: baseId },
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
      {at("action")}
      <p className="text-muted text-[0.8125rem]">
        Änderungen durch eine Regel lösen keine weitere Regel aus.
      </p>
    </FormSheet>
  );
}
