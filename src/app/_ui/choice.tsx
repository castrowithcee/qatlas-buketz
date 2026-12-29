import type {
  ButtonHTMLAttributes,
  InputHTMLAttributes,
  ReactNode,
  SelectHTMLAttributes,
} from "react";
import type { Color } from "@/lib/catalogs/rules";
import { StatusSign } from "./status";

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

/** The sign of a switch, inside the element with `role="switch"`. */
export function SwitchMark({ on }: { on: boolean }) {
  return (
    <span
      aria-hidden="true"
      className={`flex h-6 w-10 items-center rounded-full border p-0.5 ${on ? "border-accent bg-accent justify-end" : "border-control bg-bg justify-start"}`}
    >
      <span
        className={`size-4 rounded-full ${on ? "bg-accent-fg" : "bg-control"}`}
      />
    </span>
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

/** One of several choices with a line that explains it. The whole of it is the touch target. */
export function RadioRow({
  label,
  detail,
  ...input
}: { label: string; detail: ReactNode } & Omit<
  InputHTMLAttributes<HTMLInputElement>,
  "type" | "children"
>) {
  return (
    <label className="min-h-target flex items-center gap-3 text-sm">
      <input
        type="radio"
        className="accent-accent size-5 min-h-0 min-w-0 shrink-0"
        {...input}
      />
      <span className="flex min-w-0 flex-col">
        <span className={`font-semibold ${input.disabled ? "text-muted" : ""}`}>
          {label}
        </span>
        <span className="text-muted wrap-anywhere">{detail}</span>
      </span>
    </label>
  );
}

/** A checkbox that is a submit button, so that ticking it works without JavaScript. */
export function CheckButton({
  checked,
  color,
  ...button
}: {
  checked: boolean;
  /** Of the status of the task; without it the sign has its own tone. */
  color?: Color;
} & ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <button
      type="submit"
      role="checkbox"
      aria-checked={checked}
      className="min-h-target min-w-target flex shrink-0 items-center justify-center disabled:opacity-60"
      {...button}
    >
      <StatusSign
        mark={checked ? "done" : "open"}
        color={color}
        className="size-[1.125rem]"
      />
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
  compact = false,
  disabled,
}: {
  label: string;
  name: string;
  options: { id: T; label: ReactNode }[];
  /** Null: none of them. */
  value?: T | null;
  defaultValue?: T;
  onChange?: (id: T) => void;
  /** In a bar above some content: its label is only read aloud. */
  compact?: boolean;
  disabled?: boolean;
}) {
  return (
    <fieldset className="min-w-0 disabled:opacity-60" disabled={disabled}>
      <legend className={compact ? "sr-only" : "mb-1 text-sm"}>{label}</legend>
      <div
        className={
          compact
            ? "bg-active rounded-control flex flex-wrap p-0.5"
            : "border-control rounded-control flex flex-wrap gap-1 border p-1"
        }
      >
        {options.map((option) => (
          <label
            key={option.id}
            className={`has-focus-visible:outline-accent flex flex-1 cursor-pointer items-center justify-center has-checked:font-semibold has-focus-visible:outline-2 ${compact ? "text-muted has-checked:bg-bg has-checked:text-fg has-checked:ring-control pointer-coarse:min-h-target min-h-7 rounded-[0.375rem] px-2.5 text-[0.8125rem] has-checked:ring-1 max-md:px-2" : "min-h-target rounded-control has-checked:bg-active gap-2 px-3 text-sm"}`}
          >
            {/* The radio dot marks the choice without relying on colour, else frame and weight do. */}
            <input
              type="radio"
              name={name}
              value={option.id}
              className={
                compact
                  ? "sr-only min-h-0 min-w-0"
                  : "accent-accent size-4 min-h-0 min-w-0 shrink-0"
              }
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
