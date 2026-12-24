"use client";

import {
  useEffect,
  useId,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent,
} from "react";
import { Button } from "@/app/_ui/button";
import { readFieldValue } from "@/app/_ui/field-value";
import { Notice } from "@/app/_ui/form";
import { Sheet } from "@/app/_ui/sheet";
import { useSave } from "@/app/_ui/use-save";
import type { BaseEntry, BasePerson } from "@/lib/bases";
import { createEntryAction } from "../../../entry-actions";
import { isEditable, textsOf, valueTexts, type Texts } from "./entry-text";
import { inputName, inputsKey, NEW, useSource } from "./source";
import type { EntryField } from "./types";
import { INPUT, submitOnEnter, ValueInput } from "./value-input";

/** The default as an input shows it, nothing where it can no longer be chosen. */
function presetOf(
  { type, defaultValue, options }: EntryField,
  people: BasePerson[],
): string[] {
  const texts = textsOf(defaultValue ?? undefined);
  const choices =
    type === "person"
      ? people.filter(({ member }) => member)
      : type === "single_select" || type === "multi_select"
        ? options.filter(({ active }) => active)
        : null;
  return !choices || texts.every((id) => choices.some((one) => one.id === id))
    ? texts
    : [];
}

/**
 * A new entry, created with its name alone, right in the table. Where other fields must be filled
 * as well, or it stands elsewhere, it is a sheet with them.
 */
export function NewEntry({
  presets,
  elsewhere,
  onCreated,
  onClose,
}: {
  /** Values that come along without being asked for. */
  presets: Texts;
  /** Its place is not at the end of the table. */
  elsewhere: boolean;
  onCreated: (entry: BaseEntry) => void;
  onClose: () => void;
}) {
  const { place, fields, people } = useSource();
  const formId = useId();
  const form = useRef<HTMLFormElement>(null);
  /** What the server asked for, though it seemed to have a default. */
  const [asked, setAsked] = useState<string[]>([]);
  const preset = (field: EntryField) =>
    presets[field.id] ?? presetOf(field, people);
  const wanted = fields.filter(
    (field, index) =>
      isEditable(field) &&
      (index === 0 ||
        asked.includes(field.id) ||
        (field.required && preset(field).length === 0)),
  );
  const save = useSave<Texts>({
    key: inputsKey(place) + inputName(NEW, NEW),
    value: {},
    version: 0,
    async send(values) {
      const sent = new FormData();
      for (const [name, text] of Object.entries({
        ...place,
        values: JSON.stringify({ ...presets, ...values }),
      })) {
        sent.set(name, text);
      }
      const answer = await createEntryAction(null, sent);
      if (answer.status === "created") {
        onCreated(answer.entry);
        return { status: "dropped" };
      }
      const { fieldId } = answer;
      if (fieldId) setAsked((all) => [...new Set([...all, fieldId])]);
      return answer;
    },
  });
  const values = Object.fromEntries(
    wanted.map((field) => [field.id, save.value[field.id] ?? preset(field)]),
  );
  const taken = fields.flatMap((field) => {
    const texts = presets[field.id];
    if (!texts?.length || wanted.includes(field)) return [];
    const value = valueTexts(field, readFieldValue(field.type, texts), people);
    return [`${field.name}: ${value.join(", ")}`];
  });
  const isSheet = elsewhere || wanted.length > 1;
  useEffect(() => {
    form.current!.querySelector<HTMLElement>(INPUT)?.focus();
  }, [isSheet]);

  function cancel() {
    save.discard();
    onClose();
  }
  function onSubmit(event: FormEvent) {
    event.preventDefault();
    if (save.sending) return;
    save.edit(values);
    save.save();
  }
  function onKeyDown(event: KeyboardEvent<HTMLElement>) {
    submitOnEnter(event);
    // A sheet has its own way out.
    if (isSheet || event.key !== "Escape" || event.nativeEvent.isComposing) {
      return;
    }
    event.preventDefault();
    cancel();
  }

  const inputs = wanted.map((field, index) => (
    <ValueInput
      key={field.id}
      field={field}
      texts={values[field.id]!}
      people={people}
      // Nobody could tell a nameless one apart.
      required={index === 0 || field.required}
      rows={field.type === "text" ? 1 : undefined}
      onChange={(texts) => save.edit({ ...values, [field.id]: texts })}
    />
  ));
  const message = (
    <>
      {taken.length > 0 && (
        <p className="text-muted text-sm wrap-anywhere">
          Aus der Ansicht übernommen: {taken.join(", ")}
        </p>
      )}
      {save.message && <Notice tone="error">{save.message}</Notice>}
    </>
  );
  const buttons = (
    <>
      <Button
        type="submit"
        form={formId}
        look="primary"
        aria-busy={save.sending}
      >
        Anlegen
      </Button>
      <Button onClick={cancel}>Abbrechen</Button>
    </>
  );
  const shared = { id: formId, ref: form, onSubmit, onKeyDown };
  return isSheet ? (
    <Sheet title="Neuer Eintrag" onClose={cancel} footer={buttons}>
      {message}
      <form {...shared} className="flex flex-col gap-4">
        {inputs}
      </form>
    </Sheet>
  ) : (
    <form
      {...shared}
      aria-label="Neuer Eintrag"
      className="flex w-full flex-col gap-2 p-0.5 md:w-80"
    >
      {inputs}
      {message}
      <div className="flex flex-wrap gap-2">{buttons}</div>
    </form>
  );
}
