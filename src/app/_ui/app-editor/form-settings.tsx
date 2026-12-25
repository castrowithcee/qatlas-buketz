import { useId, useLayoutEffect, useRef, useState } from "react";
import { textsOf } from "@/app/(app)/workspaces/[id]/bases/[baseId]/tabellen/[tableId]/entry-text";
import type { AppEditorOptions } from "@/lib/apps";
import { MAX_APP_TEXT, type AppBlock } from "@/lib/apps/format";
import { checkFieldValue } from "@/lib/fields/value";
import { Button } from "../button";
import { Check, Select } from "../choice";
import { FieldInput } from "../field-input";
import { readFieldValue } from "../field-value";
import { valueReason } from "../value-reason";
import { firstFields } from "./form-defaults";
import { TextInput } from "./inputs";
import { changeOf, pageTable } from "./kind-settings";
import type { BlockSettingsProps } from "./kinds";
import { withValue } from "./pages";

/** What is set of a form and of a button, see kinds.ts. */

type Table = AppEditorOptions["tables"][number];
type Field = Table["fields"][number];
type FormBlock = Extract<AppBlock, { type: "form" }>;
type Asked = FormBlock["fields"][number];
type Preset = NonNullable<FormBlock["presets"]>[number];

const withPresets = (block: FormBlock, presets: Preset[]) =>
  withValue(block, "presets", presets.length > 0 ? presets : undefined);

/** A field is never asked for and preset at once. */
const asking = (block: FormBlock, fieldId: string): FormBlock =>
  withPresets(
    { ...block, fields: [...block.fields, { fieldId }] },
    (block.presets ?? []).filter((one) => one.fieldId !== fieldId),
  );

function firstValue(field: Field): Preset {
  const { id: fieldId, type, options } = field;
  if (type === "date") return { fieldId, computed: "today" };
  const option = options.find(({ active }) => active)?.id ?? "";
  const value =
    type === "checkbox"
      ? true
      : type === "number"
        ? 0
        : type === "multi_select"
          ? option
            ? [option]
            : []
          : type === "single_select"
            ? option
            : "";
  return { fieldId, value };
}

export function FormSettings({ block, options, onChange }: BlockSettingsProps) {
  /** The button that keeps the focus while its field moves. */
  const moved = useRef<string | null>(null);
  const list = useRef<HTMLUListElement>(null);
  useLayoutEffect(() => {
    if (!moved.current) return;
    list.current
      ?.querySelector<HTMLElement>(`[data-move="${moved.current}"]`)
      ?.focus();
    moved.current = null;
  });
  if (block.type !== "form") return null;
  const change = changeOf(onChange, "form");
  const table = options.tables.find(({ id }) => id === block.tableId);
  const fieldOf = (id: string) => table?.fields.find((one) => one.id === id);
  const nameOf = (id: string) => fieldOf(id)?.name ?? "Feld gibt es nicht mehr";
  const presets = block.presets ?? [];
  const isAsked = (id: string) =>
    block.fields.some((one) => one.fieldId === id);
  const isPreset = (id: string) => presets.some((one) => one.fieldId === id);
  const others = (table?.fields ?? []).filter(
    ({ id, asked }) => asked && !isAsked(id),
  );
  const missing = (table?.fields ?? []).filter(
    ({ id, demanded }) => demanded && !isAsked(id) && !isPreset(id),
  );
  const changeField = (
    fieldId: string,
    set: (one: Asked) => Asked,
    gesture?: string,
  ) =>
    change(
      (form) => ({
        ...form,
        fields: form.fields.map((one) =>
          one.fieldId === fieldId ? set(one) : one,
        ),
      }),
      gesture,
    );
  const move = (at: number, by: number) => {
    const fieldId = block.fields[at]!.fieldId;
    if (at + by < 0 || at + by >= block.fields.length) return;
    moved.current = `${fieldId}:${by}`;
    change((form) => {
      const fields = [...form.fields];
      fields.splice(at + by, 0, ...fields.splice(at, 1));
      return { ...form, fields };
    });
  };
  const changePreset = (fieldId: string, next: Preset, gesture?: string) =>
    change(
      (form) =>
        withPresets(
          form,
          (form.presets ?? []).map((one) =>
            one.fieldId === fieldId ? next : one,
          ),
        ),
      gesture,
    );
  const presettable = (table?.fields ?? []).filter(
    ({ id, type, options, preset }) =>
      preset &&
      !isAsked(id) &&
      !isPreset(id) &&
      // Without an option there is nothing to preset.
      (type !== "single_select" || options.some(({ active }) => active)),
  );
  return (
    <>
      <Select
        label="Tabelle"
        options={[
          ...(table ? [] : [{ id: block.tableId, name: "Gibt es nicht mehr" }]),
          ...options.tables,
        ]}
        value={block.tableId}
        onChange={({ target }) => {
          const next = options.tables.find(({ id }) => id === target.value);
          const fields = next && firstFields(next);
          if (!next || !fields?.length) return;
          change((one) =>
            withPresets({ ...one, tableId: next.id, fields }, []),
          );
        }}
      />
      <TextInput
        label="Titel"
        maxLength={200}
        value={block.title ?? ""}
        onChange={(title, visit) =>
          change(
            (one) =>
              withValue(one, "title", title.trim() === "" ? undefined : title),
            `title:${block.id}:${visit}`,
          )
        }
      />
      <fieldset className="min-w-0 text-sm">
        <legend className="mb-1">Felder</legend>
        <ul ref={list} className="flex flex-col gap-2">
          {block.fields.map((one, at) => {
            const field = fieldOf(one.fieldId);
            const name = nameOf(one.fieldId);
            return (
              <li
                key={one.fieldId}
                aria-label={name}
                className="border-line rounded-box flex min-w-0 flex-col gap-1 border p-2"
              >
                <div className="flex min-w-0 items-center justify-between gap-1">
                  <Check
                    checked
                    disabled={block.fields.length === 1}
                    onChange={() =>
                      change((form) => ({
                        ...form,
                        fields: form.fields.filter(
                          ({ fieldId }) => fieldId !== one.fieldId,
                        ),
                      }))
                    }
                  >
                    {name}
                  </Check>
                  <span className="flex shrink-0">
                    <Button
                      look="quiet"
                      icon="up"
                      label={`${name} nach oben`}
                      data-move={`${one.fieldId}:-1`}
                      aria-disabled={at === 0 || undefined}
                      onClick={() => move(at, -1)}
                    />
                    <Button
                      look="quiet"
                      icon="down"
                      label={`${name} nach unten`}
                      data-move={`${one.fieldId}:1`}
                      aria-disabled={
                        at === block.fields.length - 1 || undefined
                      }
                      onClick={() => move(at, 1)}
                    />
                  </span>
                </div>
                <TextInput
                  label={`Beschriftung für ${name}`}
                  maxLength={200}
                  value={one.label ?? ""}
                  onChange={(label, visit) =>
                    changeField(
                      one.fieldId,
                      (asked) =>
                        withValue(
                          asked,
                          "label",
                          label.trim() === "" ? undefined : label,
                        ),
                      `label:${block.id}:${one.fieldId}:${visit}`,
                    )
                  }
                />
                <Check
                  checked={field?.demanded || (one.required ?? false)}
                  disabled={field?.demanded}
                  onChange={({ target }) =>
                    changeField(one.fieldId, (asked) =>
                      withValue(asked, "required", target.checked),
                    )
                  }
                >
                  {`${name} ist Pflicht`}
                </Check>
                {field?.type === "link" && (
                  <p className="text-muted text-xs">
                    Wer die App nutzt, sieht die Namen der verknüpften Einträge.
                  </p>
                )}
              </li>
            );
          })}
        </ul>
        {others.map(({ id, name }) => (
          <Check
            key={id}
            checked={false}
            onChange={() => change((one) => asking(one, id))}
          >
            {name}
          </Check>
        ))}
      </fieldset>
      {missing.map(({ id, name }) => (
        <p key={id} role="status" className="text-notice text-xs">
          {`„${name}“ ist in der Tabelle Pflicht. Ohne das Feld oder eine Vorgabe lässt sich das Formular nicht absenden.`}
        </p>
      ))}
      <fieldset className="flex min-w-0 flex-col gap-2 text-sm">
        <legend className="mb-1">Feste Vorgaben</legend>
        {presets.map((preset) => {
          const field = fieldOf(preset.fieldId);
          const name = nameOf(preset.fieldId);
          return (
            <div
              key={preset.fieldId}
              role="group"
              aria-label={`Vorgabe für ${name}`}
              className="border-line rounded-box flex min-w-0 flex-col items-start gap-1 border p-2"
            >
              {field && (
                <PresetValue
                  field={field}
                  preset={preset}
                  onChange={(next, visit) =>
                    changePreset(
                      preset.fieldId,
                      next,
                      `preset:${block.id}:${preset.fieldId}:${visit}`,
                    )
                  }
                />
              )}
              <Button
                icon="trash"
                onClick={() =>
                  change((one) =>
                    withPresets(
                      one,
                      (one.presets ?? []).filter(
                        ({ fieldId }) => fieldId !== preset.fieldId,
                      ),
                    ),
                  )
                }
              >
                {`Vorgabe für ${name} entfernen`}
              </Button>
            </div>
          );
        })}
        {presettable.length > 0 && (
          <Select
            label="Vorgabe hinzufügen"
            empty="Feld wählen"
            options={presettable}
            value=""
            onChange={({ target }) => {
              const field = fieldOf(target.value);
              if (field) {
                change((one) =>
                  withPresets(one, [...(one.presets ?? []), firstValue(field)]),
                );
              }
            }}
          />
        )}
      </fieldset>
      <TextInput
        label="Text nach dem Absenden"
        multiline
        maxLength={MAX_APP_TEXT}
        value={block.thanks ?? ""}
        onChange={(thanks, visit) =>
          change(
            (one) =>
              withValue(
                one,
                "thanks",
                thanks.trim() === "" ? undefined : thanks,
              ),
            `thanks:${block.id}:${visit}`,
          )
        }
      />
    </>
  );
}

let visits = 0;

function PresetValue({
  field: { id, type, name, options },
  preset,
  onChange,
}: {
  field: Field;
  preset: Preset;
  onChange: (preset: Preset, visit: number) => void;
}) {
  /** What is entered stays until the input is left, also what is no value yet. */
  const [typed, setTyped] = useState<string[] | null>(null);
  const visit = useRef(0);
  const isToday = "computed" in preset;
  const stored = isToday
    ? []
    : Array.isArray(preset.value)
      ? preset.value
      : textsOf(preset.value);
  const texts = typed ?? stored;
  const errorId = useId();
  const isValue = (value: unknown) =>
    checkFieldValue(type, value, {
      optionIds: new Set(
        options.filter(({ active }) => active).map(({ id }) => id),
      ),
      accountIds: new Set(),
    }).ok;
  const error =
    typed && !isValue(readFieldValue(type, typed) ?? "")
      ? valueReason(type, typed)
      : null;
  return (
    <div
      className="flex w-full min-w-0 flex-col gap-1"
      onFocus={() => {
        visit.current = ++visits;
      }}
      onBlur={() => setTyped(null)}
    >
      {!isToday && (
        <FieldInput
          type={type}
          name={`preset.${id}`}
          label={name}
          value={type === "multi_select" ? texts : (texts[0] ?? null)}
          options={options}
          errorId={error ? errorId : undefined}
          onChange={(next) => {
            setTyped(next);
            const value = readFieldValue(type, next) ?? "";
            // What does not fit would keep the whole draft from being saved.
            if (!isValue(value)) return;
            onChange({ fieldId: id, value: value as string }, visit.current);
          }}
        />
      )}
      {error && (
        <p id={errorId} role="status" className="text-negative text-xs">
          {error}
        </p>
      )}
      {type === "date" && (
        <Check
          checked={isToday}
          onChange={({ target }) => {
            setTyped(null);
            onChange(
              target.checked
                ? { fieldId: id, computed: "today" }
                : {
                    fieldId: id,
                    value: new Date().toISOString().slice(0, 10),
                  },
              ++visits,
            );
          }}
        >
          {`${name}: immer der Tag des Absendens`}
        </Check>
      )}
    </div>
  );
}

export function ButtonSettings(props: BlockSettingsProps) {
  const { block, options, onChange } = props;
  const table = pageTable(props);
  if (block.type !== "button" || !table) return null;
  const change = changeOf(onChange, "button");
  const rules = options.rules.filter(({ tableId }) => tableId === table.id);
  const rule = rules.find(({ id }) => id === block.ruleId);
  return (
    <>
      <Select
        label="Löst diese Regel aus"
        options={[
          ...(rule ? [] : [{ id: block.ruleId, name: "Gibt es nicht mehr" }]),
          ...rules.map(({ id, label }) => ({ id, name: label })),
        ]}
        value={block.ruleId}
        onChange={({ target }) => {
          const next = rules.find(({ id }) => id === target.value);
          if (!next) return;
          change((one) => ({
            ...one,
            ruleId: next.id,
            // A label of its own stays.
            label: one.label === rule?.label ? next.label : one.label,
          }));
        }}
      />
      {rule && !rule.usable && (
        <p role="status" className="text-notice text-xs">
          Diese Regel läuft gerade nicht. Der Knopf tut dann nichts.
        </p>
      )}
      <TextInput
        label="Beschriftung"
        maxLength={200}
        emptyNote="Ohne Beschriftung geht es nicht."
        value={block.label}
        onChange={(label, visit) =>
          change((one) => ({ ...one, label }), `label:${block.id}:${visit}`)
        }
      />
    </>
  );
}
