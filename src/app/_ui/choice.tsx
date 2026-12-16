"use client";

import { useId, type ReactNode } from "react";

/** Single choice of a few short options, real radio buttons underneath. */
export function Segmented<T extends string>({
  label,
  showLabel = false,
  value,
  options,
  onChange,
}: {
  label: string;
  showLabel?: boolean;
  value: T;
  options: { id: T; label: ReactNode }[];
  onChange: (id: T) => void;
}) {
  const name = useId();
  return (
    <fieldset className="min-w-0">
      <legend className={showLabel ? "mb-1 text-sm" : "sr-only"}>
        {label}
      </legend>
      <div className="bg-active flex flex-wrap rounded-md p-0.5">
        {options.map((option) => (
          <label
            key={option.id}
            className="has-checked:bg-surface has-checked:ring-control has-focus-visible:outline-accent flex min-h-11 flex-1 cursor-pointer items-center justify-center gap-1.5 rounded px-3 text-sm whitespace-nowrap has-checked:font-medium has-checked:ring-1 has-focus-visible:outline-2"
          >
            <input
              type="radio"
              name={name}
              className="sr-only min-h-0 min-w-0"
              checked={option.id === value}
              onChange={() => onChange(option.id)}
            />
            {option.label}
          </label>
        ))}
      </div>
    </fieldset>
  );
}

/** Checkbox whose whole label is the touch target. */
export function Check({
  checked,
  disabled,
  onChange,
  hideLabel = false,
  children,
}: {
  checked: boolean;
  disabled?: boolean;
  onChange: (checked: boolean) => void;
  hideLabel?: boolean;
  children: ReactNode;
}) {
  return (
    <label
      className={`flex min-h-11 min-w-11 items-center gap-3 text-sm ${hideLabel ? "justify-center" : ""} ${disabled ? "" : "cursor-pointer"}`}
    >
      <input
        type="checkbox"
        className="accent-fg size-5 min-h-0 min-w-0 shrink-0"
        checked={checked}
        disabled={disabled}
        onChange={(event) => onChange(event.target.checked)}
      />
      <span className={hideLabel ? "sr-only" : ""}>{children}</span>
    </label>
  );
}
