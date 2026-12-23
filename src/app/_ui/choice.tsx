import type {
  ButtonHTMLAttributes,
  InputHTMLAttributes,
  ReactNode,
  SelectHTMLAttributes,
} from "react";
import { Icon } from "./icons";

/** Look of text inputs, textareas and selects. */
export const controlClass =
  "border-control bg-bg text-fg min-h-9 w-full min-w-0 rounded-control border px-[0.6875rem] py-1 text-sm pointer-coarse:min-h-11";

/** Native select. `empty` is the label of the option that stands for no value. */
export function Select({
  label,
  options,
  empty,
  hideLabel,
  ...select
}: {
  label: string;
  options: { id: string; name: string }[];
  empty?: string;
  /** For a select in a row whose context already says what it chooses. */
  hideLabel?: boolean;
} & SelectHTMLAttributes<HTMLSelectElement>) {
  return (
    <label className="flex min-w-0 flex-col gap-1 text-sm">
      <span className={hideLabel ? "sr-only" : "break-words"}>{label}</span>
      <select className={controlClass} {...select}>
        {empty !== undefined && <option value="">{empty}</option>}
        {options.map((option) => (
          <option key={option.id} value={option.id}>
            {option.name}
          </option>
        ))}
      </select>
    </label>
  );
}

/** Checkbox whose whole label is the touch target. */
export function Check({
  children,
  ...input
}: { children: ReactNode } & Omit<
  InputHTMLAttributes<HTMLInputElement>,
  "type" | "children"
>) {
  return (
    <label className="min-h-target flex items-center gap-3 text-sm">
      <input
        type="checkbox"
        className="accent-accent size-5 min-h-0 min-w-0 shrink-0"
        {...input}
      />
      <span className="min-w-0 break-words">{children}</span>
    </label>
  );
}

/** A checkbox that is a submit button, so that ticking it works without JavaScript. */
export function CheckButton({
  checked,
  ...button
}: { checked: boolean } & ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <button
      type="submit"
      role="checkbox"
      aria-checked={checked}
      className="min-h-target min-w-target flex shrink-0 items-center justify-center disabled:opacity-60"
      {...button}
    >
      <span
        aria-hidden="true"
        className={`border-fg flex size-5 items-center justify-center rounded border ${checked ? "bg-accent text-accent-fg" : ""}`}
      >
        {checked && <Icon name="check" />}
      </span>
    </button>
  );
}

/** Single choice of a few short options, real radio buttons underneath. */
export function Segmented<T extends string>({
  label,
  name,
  options,
  value,
  defaultValue,
  onChange,
}: {
  label: string;
  name: string;
  options: { id: T; label: ReactNode }[];
  value?: T;
  defaultValue?: T;
  onChange?: (id: T) => void;
}) {
  return (
    <fieldset className="min-w-0">
      <legend className="mb-1 text-sm">{label}</legend>
      <div className="border-control rounded-control flex flex-wrap gap-1 border p-1">
        {options.map((option) => (
          <label
            key={option.id}
            className="min-h-target rounded-control has-checked:bg-active has-focus-visible:outline-accent flex flex-1 cursor-pointer items-center justify-center gap-2 px-3 text-sm has-checked:font-semibold has-focus-visible:outline-2"
          >
            {/* The visible radio dot marks the choice without relying on colour. */}
            <input
              type="radio"
              name={name}
              value={option.id}
              className="accent-accent size-4 min-h-0 min-w-0 shrink-0"
              checked={value === undefined ? undefined : option.id === value}
              defaultChecked={
                value === undefined ? option.id === defaultValue : undefined
              }
              onChange={() => onChange?.(option.id)}
            />
            {option.label}
          </label>
        ))}
      </div>
    </fieldset>
  );
}
