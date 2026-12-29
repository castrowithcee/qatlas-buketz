import type { ComponentProps } from "react";
import { controlClass, Select } from "@/app/_ui/choice";
import { DateField } from "@/app/_ui/date-field";
import { FieldInput } from "@/app/_ui/field-input";
import { Field } from "@/app/_ui/form";
import { TimeField } from "@/app/_ui/time-field";
import { valueOptions } from "@/app/_ui/value-options";
import { labelOf, type Control, type Values } from "./values";

const ZONES = "time-zones";

/** What the inputs for a time zone suggest. Once on every page that has some. */
export function TimeZones({ names }: { names: string[] }) {
  return (
    <datalist id={ZONES}>
      {names.map((zone) => (
        <option key={zone} value={zone} />
      ))}
    </datalist>
  );
}

/** The inputs of one control of a task, filled with `values`. */
export function ControlInput({
  control,
  values,
  hideLabel,
  textLook,
  onChange,
}: {
  control: Control;
  values: Values;
  /** For an input whose name already stands beside it. */
  hideLabel?: boolean;
  textLook?: ComponentProps<typeof FieldInput>["textLook"];
  /** The texts of the input with the name. With it, the inputs are controlled by `values`. */
  onChange?: (name: string, texts: string[]) => void;
}) {
  const { name, kind, choices = [], required, maxLength } = control;
  const label = labelOf(control);
  const bound = (input: string) => {
    const text = values[input]?.[0] ?? "";
    return onChange
      ? {
          name: input,
          value: text,
          onChange: ({ target }: { target: { value: string } }) =>
            onChange(input, target.value === "" ? [] : [target.value]),
        }
      : { name: input, defaultValue: text };
  };
  if (kind === "moment") {
    return (
      <fieldset className="flex min-w-0 flex-col gap-2 text-sm">
        <legend className={hideLabel ? "sr-only" : "mb-1 break-words"}>
          {label}
        </legend>
        <div className="flex flex-wrap gap-2">
          <div className="min-w-0 flex-1 basis-32">
            <DateField
              label={`${label}: Datum`}
              hideLabel
              {...bound(`${name}.date`)}
            />
          </div>
          <div className="min-w-0 flex-1 basis-32">
            <TimeField
              label={`${label}: Uhrzeit, leer für ganztägig`}
              hideLabel
              placeholder="Ganztägig"
              {...bound(`${name}.time`)}
            />
          </div>
        </div>
        <input
          aria-label={`${label}: Zeitzone der Uhrzeit`}
          list={ZONES}
          autoComplete="off"
          className={controlClass}
          {...bound(`${name}.zone`)}
        />
      </fieldset>
    );
  }
  if (kind === "line") {
    return (
      <Field
        label={label}
        hideLabel={hideLabel}
        required={required}
        maxLength={maxLength}
        autoComplete="off"
        {...bound(name)}
      />
    );
  }
  // Without an empty entry.
  if (kind === "choice" && required) {
    return (
      <Select
        label={label}
        hideLabel={hideLabel}
        options={valueOptions(choices)}
        {...bound(name)}
      />
    );
  }
  const type =
    control.field?.type ??
    (name === "assignee"
      ? "person"
      : kind === "choices"
        ? "multi_select"
        : kind === "choice"
          ? "single_select"
          : "text");
  return (
    <FieldInput
      type={type}
      name={name}
      label={label}
      hideLabel={hideLabel}
      value={
        type === "multi_select"
          ? (values[name] ?? [])
          : (values[name]?.[0] ?? "")
      }
      options={choices}
      people={choices}
      scope={control.people}
      empty="Leer"
      rows={name === "description" ? 8 : 2}
      maxLength={maxLength}
      textLook={textLook}
      onChange={onChange && ((texts) => onChange(name, texts))}
    />
  );
}
