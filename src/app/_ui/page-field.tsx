"use client";

import { useLayoutEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import type { PageField } from "@/lib/fields";
import type { PagePlace } from "@/lib/pages";
import { Avatar } from "./actor";
import { Button } from "./button";
import { FieldDescription } from "./field-description";
import { FieldInput } from "./field-input";
import { BASE_FIELD_TYPE_ICONS } from "./field-type-labels";
import { formatFieldValue } from "./field-value";
import { Notice } from "./form";
import { Menu } from "./menu";
import {
  ChosenChips,
  ChosenProperty,
  PropertySaveBar,
  PropertySaveMark,
  REMOVE,
} from "./page-choice";
import { namedChoices } from "./named-choices";
import { savePageFieldAction } from "./page-field-actions";
import { PropertyLine, type PropertyState } from "./page-property";
import { reloadPlace } from "./page-tree-store";
import { pickedName, type PersonName } from "./picked-people";
import { useInPlaceForm } from "./use-in-place-form";
import { useSave } from "./use-save";
import { valueOptions } from "./value-options";

export type FieldPage = {
  accountId: string;
  place: PagePlace;
  pageId: string;
  version: number;
  /** Whose names are known, at least of those the values name. */
  people: PersonName[];
};
type Props = FieldPage & {
  field: PageField;
  /** The texts of its value, sorted, so that the same options are the same value. */
  value: string[];
};

const YES_OR_NO = [
  { id: "true", name: "Ja" },
  { id: "false", name: "Nein" },
];

/** The value of a custom field at a page. */
export function PageFieldProperty({
  state,
  ...props
}: Props & {
  /** Without it the value is only shown. */
  state?: PropertyState;
}) {
  if (state) return <EditedField {...props} {...state} />;
  const { field, value } = props;
  if (value.length === 0) return null;
  return (
    <PropertyLine {...lineOf(field)}>
      <ShownValue {...props} />
      <Tip field={field} />
    </PropertyLine>
  );
}

const lineOf = ({ name, type }: PageField) => ({
  name,
  icon: BASE_FIELD_TYPE_ICONS[type],
});

const Tip = ({ field: { name, description } }: { field: PageField }) =>
  description && <FieldDescription name={name} text={description} />;

function ShownValue({
  field: { type, options },
  value,
  people,
}: Pick<Props, "field" | "value" | "people">) {
  if (options) {
    return (
      <ChosenChips choices={namedChoices(options)} ids={value} none="Leer" />
    );
  }
  const [first] = value;
  if (first === undefined) return <span className="text-muted">Leer</span>;
  if (type === "person") {
    const name =
      people.find(({ id }) => id === first)?.name ?? pickedName(first);
    return (
      <span className="inline-flex min-w-0 items-center gap-1.5">
        <Avatar name={name} id={first} />
        <span className="min-w-0 wrap-anywhere">{name}</span>
      </span>
    );
  }
  return (
    <span className="min-w-0 wrap-anywhere whitespace-pre-wrap">
      {type === "checkbox"
        ? YES_OR_NO.find(({ id }) => id === first)?.name
        : formatFieldValue(type, first, [])}
    </span>
  );
}

function EditedField({
  accountId,
  place,
  pageId,
  version,
  people,
  field,
  value,
  ...state
}: Props & PropertyState) {
  const trigger = useRef<HTMLButtonElement>(null);
  const { type, options } = field;
  const saving: Saved = {
    // Another type has other texts.
    key: `${accountId}:page:${pageId}:field.${field.id}:${type}`,
    async send(next, base) {
      const answer = await savePageFieldAction({
        place: { kind: place.kind, id: place.id },
        pageId,
        fieldId: field.id,
        value: next,
        base,
      });
      if (answer.status === "saved") reloadPlace(place.id);
      return answer;
    },
  };
  const save = useSave<string[]>({ ...saving, value, version });
  const chosen = save.value;
  if (!state.isOpen && !save.unsent && chosen.length === 0) return null;

  const line = lineOf(field);
  const tip = <Tip field={field} />;
  const show = (value: string[]) => (
    <ShownValue field={field} value={value} people={people} />
  );

  if (!field.selectable) {
    return (
      <PropertyLine
        {...line}
        below={<PropertySaveBar save={save} trigger={trigger} show={show} />}
      >
        {show(chosen)}
        <span className="text-muted text-[0.8125rem]">
          {field.archived
            ? "Das Feld ist archiviert."
            : "Das Feld gehört zu einem anderen Projekt."}
        </span>
        {tip}
        <Menu
          label={`Aktionen für ${field.name}`}
          look="quiet"
          className="max-md:size-[44px]!"
          items={[{ id: "remove", label: REMOVE, icon: "trash", danger: true }]}
          onSelect={() => {
            save.edit([]);
            save.save();
          }}
        />
        <PropertySaveMark save={save} />
      </PropertyLine>
    );
  }

  if (!options && type !== "checkbox" && type !== "person") {
    return (
      <PropertyLine
        {...line}
        // At once, because phones open the keyboard only while the tap is handled.
        button={{ ref: trigger, onClick: () => flushSync(state.onOpen) }}
        input={
          state.isOpen && (
            <ValueForm
              field={field}
              saving={saving}
              seen={{ value: save.confirmed, version }}
              onClose={(byKey) => {
                flushSync(state.onClose);
                if (byKey) trigger.current?.focus();
              }}
            />
          )
        }
        mark={
          <>
            {!state.isOpen && tip}
            <PropertySaveMark save={save} />
          </>
        }
        below={
          !state.isOpen && (
            <PropertySaveBar save={save} trigger={trigger} show={show} />
          )
        }
      >
        {show(chosen)}
      </PropertyLine>
    );
  }

  // Inactive ones can only be taken away.
  const choices = options
    ? namedChoices(
        options.filter(
          ({ id, active }) => active || save.confirmed.includes(id),
        ),
      )
    : YES_OR_NO;
  return (
    <ChosenProperty
      {...line}
      {...state}
      save={save}
      show={show}
      tip={tip}
      options={valueOptions(choices)}
      people={
        type === "person"
          ? {
              scope: { kind: "viewers", at: { placeIds: [place.id] } },
              known: people,
            }
          : undefined
      }
      multiple={type === "multi_select"}
      removable
    />
  );
}

type Saved = Pick<Parameters<typeof useSave<string[]>>[0], "key" | "send">;

/** The input of a value, as long as it is open. What the person saw when it opened stays the basis of the change. */
function ValueForm({
  field: { name, type },
  saving,
  onClose,
  ...opened
}: {
  field: PageField;
  saving: Saved;
  seen: { value: string[]; version: number };
  onClose: (byKey: boolean) => void;
}) {
  const [seen] = useState(opened.seen);
  const save = useSave<string[]>({ ...saving, ...seen, pinned: true });
  const [before] = useState({ value: save.value, unsent: save.unsent });
  const { form, problem, enter } = useInPlaceForm({
    ...{ save, isOpen: true, before, onClose },
  });
  const element = useRef<HTMLFormElement>(null);
  useLayoutEffect(() => {
    const input = element.current!.querySelector<
      HTMLInputElement | HTMLTextAreaElement
    >("input, textarea")!;
    input.focus();
    if (input instanceof HTMLInputElement) input.select();
    else input.setSelectionRange(input.value.length, input.value.length);
  }, []);
  return (
    <form
      ref={element}
      {...form}
      // What is wrong stays readable below the input instead of in a passing bubble.
      noValidate
      className={`flex max-w-full min-w-0 flex-col items-stretch gap-1 max-md:[&_:is(input,button)]:min-h-[44px] ${type === "text" ? "w-96" : "w-60"}`}
    >
      <FieldInput
        type={type}
        name="value"
        label={name}
        hideLabel
        value={save.value[0] ?? null}
        onChange={(texts) => enter(texts)}
      />
      {problem && <Notice tone="error">{problem}</Notice>}
      {before.value.length > 0 && (
        <Button
          look="quiet"
          icon="trash"
          // The input would close when it loses the focus, and this button with it.
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => {
            save.edit([]);
            save.save();
            onClose(true);
          }}
          className="self-start text-[0.8125rem] font-normal!"
        >
          {REMOVE}
        </Button>
      )}
    </form>
  );
}
