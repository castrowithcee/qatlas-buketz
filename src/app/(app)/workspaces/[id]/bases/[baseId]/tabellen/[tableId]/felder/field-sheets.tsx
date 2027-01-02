"use client";

import Link from "next/link";
import { useRef, useState } from "react";
import { Button } from "@/app/_ui/button";
import { Check, Select } from "@/app/_ui/choice";
import { FieldInput } from "@/app/_ui/field-input";
import { typeSign } from "@/app/_ui/field-table";
import { BASE_FIELD_TYPE_LABELS } from "@/app/_ui/field-type-labels";
import { NewFieldValues, SavedFieldValues } from "@/app/_ui/field-values";
import { Field, Notice, TextArea } from "@/app/_ui/form";
import { FormSheet } from "@/app/_ui/form-sheet";
import { Sheet } from "@/app/_ui/sheet";
import { baseRulesPath } from "@/lib/auth/routes";
import { BASE_DESCRIPTION_MAX_LENGTH } from "@/lib/bases/rules";
import { ENTRY_NAME_MAX_LENGTH } from "@/lib/catalogs/rules";
import {
  BASE_FIELD_TYPES,
  hasOptions,
  isComputed,
  type BaseFieldType,
} from "@/lib/fields/value";
import {
  changeBaseFieldAction,
  changeBaseOptionAction,
  createBaseFieldAction,
  createBaseOptionAction,
} from "../../../../field-actions";
import { ConvertSection } from "./convert-section";
import { typeText } from "./field-text";
import { FormulaSheet, type FieldText } from "./formula-sheet";
import { CreateLinkSheet, EditLinkSheet } from "./link-sheet";
import { CreateLookupSheet } from "./lookup-sheet";
import type { People, Place, ShownField } from "./types";

const takesValue = (type: BaseFieldType) =>
  !isComputed(type) && type !== "link" && type !== "file" && type !== "button";

const failed = () => ({
  tone: "error" as const,
  message: "Speichern fehlgeschlagen.",
  fieldId: undefined,
  version: undefined,
});

function FormatInputs({ format }: { format: ShownField["format"] }) {
  const [kind, setKind] = useState(format?.kind ?? "plain");
  return (
    <>
      <Select
        label="Zahlenformat"
        name="format"
        value={kind}
        onChange={(event) => setKind(event.target.value as typeof kind)}
        options={[
          { id: "plain", name: "Zahl" },
          { id: "percent", name: "Prozent" },
          { id: "currency", name: "Betrag" },
        ]}
      />
      {kind === "currency" && (
        <Field
          label="Währung"
          name="currency"
          defaultValue={format?.kind === "currency" ? format.currency : "EUR"}
          autoComplete="off"
          required
          maxLength={3}
        />
      )}
    </>
  );
}

function LabelInput({ label }: { label?: string | null }) {
  return (
    <Field
      label="Beschriftung des Knopfs"
      name="label"
      defaultValue={label ?? ""}
      placeholder="Zum Beispiel Nachbestellen"
      autoComplete="off"
      required={label !== undefined}
      maxLength={50}
    />
  );
}

/** Which rule the button sets off, and the way to it. */
function ButtonRule({ place, field }: { place: Place; field: ShownField }) {
  const { rule } = field;
  const link = "min-h-target inline-flex items-center self-start underline";
  return (
    <div className="flex flex-col gap-1 text-sm">
      {rule ? (
        <p className="wrap-anywhere">
          Löst diese Regel aus: {rule.sentence}
          {!rule.active && " (ausgeschaltet)"}
        </p>
      ) : (
        <p>Der Knopf hat noch keine Regel und lässt sich nicht drücken.</p>
      )}
      <Link
        href={
          baseRulesPath(place.workspaceId, place.baseId) +
          (rule ? "" : `?tabelle=${place.tableId}&knopf=${field.id}`)
        }
        className={link}
      >
        {rule ? "Zu den Regeln" : "Regel anlegen"}
      </Link>
    </div>
  );
}

/** Required and default. A choice gets its default once it has options. */
function ValueInputs({
  baseId,
  field,
  type,
  people,
}: {
  baseId: string;
  field?: ShownField;
  type: BaseFieldType;
  people: People;
}) {
  if (!takesValue(type)) return null;
  const chosen = field?.defaultValue ?? null;
  // Who does not see the base any more stays chosen.
  const persons =
    typeof chosen === "string" && !people.some(({ id }) => id === chosen)
      ? [...people, { id: chosen, name: "Bisherige Person" }]
      : people;
  return (
    <>
      <Check
        name="required"
        value="true"
        defaultChecked={field?.required ?? false}
      >
        Pflichtfeld
      </Check>
      {(!hasOptions(type) || field) && (
        <FieldInput
          // A new input for a new type.
          key={type}
          type={type}
          name="default"
          label="Standardwert"
          value={chosen}
          options={field?.options}
          people={persons}
          scope={{ kind: "viewers", at: { placeIds: [baseId] } }}
        />
      )}
    </>
  );
}

export function CreateFieldSheet({
  place,
  after,
  people,
  onClose,
  onCreated,
}: {
  place: Place;
  /** The field to stand directly behind, by default the last one. */
  after?: string;
  people: People;
  onClose: () => void;
  onCreated: (fieldId: string, hasOptions: boolean) => void;
}) {
  const [type, setType] = useState<BaseFieldType>("text");
  const [error, setError] = useState<string>();
  const [switched, setSwitched] = useState(false);
  // Kept here, because a formula has a window of its own.
  const [text, setText] = useState<FieldText>({ name: "", description: "" });
  const typeSelect = (
    <Select
      label="Typ"
      name="type"
      value={type}
      onChange={(event) => {
        setSwitched(true);
        setType(event.target.value as BaseFieldType);
      }}
      // Some types have a window of their own, which would otherwise lose the focus of the choice.
      data-autofocus={switched ? "" : undefined}
      options={BASE_FIELD_TYPES.map((id) => ({
        id,
        name: BASE_FIELD_TYPE_LABELS[id],
        sign: typeSign(id),
      }))}
    />
  );
  if (type === "formula") {
    return (
      <FormulaSheet
        place={place}
        after={after}
        text={text}
        onText={setText}
        typeSelect={typeSelect}
        onClose={onClose}
        onSaved={(fieldId) => onCreated(fieldId, false)}
      />
    );
  }
  if (type === "link") {
    return (
      <CreateLinkSheet
        place={place}
        title="Feld anlegen"
        after={after}
        text={text}
        onText={setText}
        head={() => typeSelect}
        focusName={!switched}
        onClose={onClose}
        onCreated={(fieldId) => onCreated(fieldId, false)}
      />
    );
  }
  if (type === "lookup") {
    return (
      <CreateLookupSheet
        place={place}
        after={after}
        text={text}
        onText={setText}
        typeSelect={typeSelect}
        focusName={!switched}
        onLink={() => setType("link")}
        onClose={onClose}
        onCreated={(fieldId) => onCreated(fieldId, false)}
      />
    );
  }
  return (
    <FormSheet
      title="Feld anlegen"
      submit="Anlegen"
      error={error}
      onClose={onClose}
      onSend={async (form) => {
        for (const [name, value] of Object.entries(place)) {
          form.set(name, value);
        }
        if (after) form.set("after", after);
        const state = await createBaseFieldAction(null, form).catch(failed);
        // A button needs its rule next, which the window of the field leads to.
        if (state?.fieldId) {
          onCreated(state.fieldId, hasOptions(type) || type === "button");
        } else setError(state?.message);
      }}
    >
      <Field
        label="Name"
        name="name"
        autoComplete="off"
        required
        maxLength={ENTRY_NAME_MAX_LENGTH}
        value={text.name}
        onChange={(event) => setText({ ...text, name: event.target.value })}
        data-autofocus={switched ? undefined : ""}
      />
      {typeSelect}
      <p className="text-muted">
        Den Typ kannst du später oft noch umwandeln, mit Vorschau.
      </p>
      <TextArea
        label="Beschreibung"
        name="description"
        value={text.description}
        onChange={(event) =>
          setText({ ...text, description: event.target.value })
        }
        maxLength={BASE_DESCRIPTION_MAX_LENGTH}
      />
      {hasOptions(type) && <NewFieldValues />}
      {type === "number" && <FormatInputs format={null} />}
      {type === "button" && <LabelInput />}
      <ValueInputs baseId={place.baseId} type={type} people={people} />
    </FormSheet>
  );
}

/** What differs from the start, so that the rest of what others changed stays. */
export function changedEntries(start: FormData, now: FormData) {
  const sent = new FormData();
  const differs = (name: string) =>
    start.getAll(name).join("\n") !== now.getAll(name).join("\n");
  for (const name of ["name", "description", "label"]) {
    if (now.has(name) && differs(name)) sent.set(name, String(now.get(name)));
  }
  if (differs("format") || differs("currency")) {
    sent.set("format", String(now.get("format")));
    sent.set("currency", String(now.get("currency") ?? ""));
  }
  if (differs("required")) {
    sent.set("required", String(now.get("required") === "true"));
  }
  if (differs("default")) {
    sent.set("setDefault", "true");
    for (const value of now.getAll("default")) sent.append("default", value);
  }
  return sent;
}

type EditProps = {
  place: Place;
  field: ShownField;
  /** What it is opened for. */
  part?: "description";
  people: People;
  onClose: () => void;
};

export function EditFieldSheet(props: EditProps) {
  // Decided once, so that nothing entered is lost when the field changes.
  const [hasEditor] = useState(!!props.field.formula);
  if (props.field.type === "link") {
    return (
      <EditLinkSheet
        place={props.place}
        fieldId={props.field.id}
        title={`Feld ${props.field.name}`}
        focusDescription={props.part === "description"}
        onClose={props.onClose}
      />
    );
  }
  return hasEditor ? (
    <EditFormulaSheet {...props} />
  ) : (
    <EditValueSheet {...props} />
  );
}

function EditFormulaSheet({ place, field, part, onClose }: EditProps) {
  const [text, setText] = useState<FieldText>({
    name: field.name,
    description: field.description,
  });
  return (
    <FormulaSheet
      place={place}
      field={field}
      text={text}
      onText={setText}
      focusDescription={part === "description"}
      onClose={onClose}
      onSaved={onClose}
    />
  );
}

function withHidden(form: FormData, hidden: Record<string, string>) {
  for (const [name, value] of Object.entries(hidden)) form.set(name, value);
  return form;
}

function EditValueSheet({ place, field, part, people, onClose }: EditProps) {
  // What the person saw when they opened it.
  const [opened, setOpened] = useState(field);
  const [version, setVersion] = useState(field.version);
  const [error, setError] = useState<string>();
  // Converted meanwhile: what is entered now belongs to the new type.
  if (opened.type !== field.type) {
    setOpened(field);
    setVersion(field.version);
  }
  const start = useRef<{ type: BaseFieldType; data: FormData }>(null);
  const hidden = { ...place, fieldId: field.id };
  return (
    <Sheet title={`Feld ${opened.name}`} onClose={onClose} footer={null}>
      {error && <Notice tone="error">{error}</Notice>}
      {opened.type === "formula" && (
        <p className="text-muted text-sm">
          Diese Formel liest etwas, das du nicht sehen kannst. Du kannst hier
          nur Name und Beschreibung ändern.
        </p>
      )}
      <form
        // As it is filled before anything is entered.
        ref={(form) => {
          if (!form || start.current?.type === opened.type) return;
          const data = new FormData(form);
          // What was typed before a conversion still counts as a change.
          data.set("name", opened.name);
          data.set("description", opened.description);
          start.current = { type: opened.type, data };
        }}
        onSubmit={async (event) => {
          event.preventDefault();
          const form = changedEntries(
            start.current!.data,
            new FormData(event.currentTarget),
          );
          if ([...form.keys()].length === 0) return onClose();
          for (const [name, value] of Object.entries({
            ...hidden,
            command: "save",
            version: String(version),
          })) {
            form.set(name, value);
          }
          const state = await changeBaseFieldAction(null, form).catch(failed);
          if (state?.tone !== "error") return onClose();
          // The next send is based on what is stored now.
          if (state.version) setVersion(state.version);
          setError(state.message);
        }}
        className="flex flex-col gap-4 text-sm"
      >
        <Field
          label="Name"
          name="name"
          defaultValue={opened.name}
          autoComplete="off"
          required
          maxLength={ENTRY_NAME_MAX_LENGTH}
        />
        <p className="text-muted">Typ: {opened.detail ?? typeText(opened)}</p>
        <ConvertSection place={place} field={field} />
        <TextArea
          label="Beschreibung"
          name="description"
          defaultValue={opened.description}
          data-autofocus={part === "description" ? "" : undefined}
          maxLength={BASE_DESCRIPTION_MAX_LENGTH}
        />
        {opened.type === "number" && <FormatInputs format={opened.format} />}
        {opened.type === "button" && <LabelInput label={opened.label ?? ""} />}
        {/* The options of now, so that a new one can be chosen at once. */}
        <ValueInputs
          baseId={place.baseId}
          field={{ ...opened, options: field.options }}
          type={opened.type}
          people={people}
        />
        <Button type="submit" look="primary">
          Speichern
        </Button>
      </form>
      {field.type === "button" && <ButtonRule place={place} field={field} />}
      {hasOptions(field.type) && (
        <SavedFieldValues
          label="Werte"
          values={field.options}
          create={(form) => createBaseOptionAction(withHidden(form, hidden))}
          change={(form) => changeBaseOptionAction(withHidden(form, hidden))}
        />
      )}
    </Sheet>
  );
}
