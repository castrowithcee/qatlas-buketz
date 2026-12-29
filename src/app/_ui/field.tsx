"use client";

import type { InputHTMLAttributes, TextareaHTMLAttributes } from "react";
import { controlClass } from "./control-class";
import { useFieldError } from "./field-error";

export function Field({
  label,
  hideLabel,
  ...input
}: {
  label: string;
  /** For an input whose name already stands beside it. */
  hideLabel?: boolean;
} & InputHTMLAttributes<HTMLInputElement>) {
  const { control, error } = useFieldError(input);
  return (
    <div className="flex min-w-0 flex-col gap-1 text-sm">
      <label className="flex min-w-0 flex-col gap-1">
        <span className={hideLabel ? "sr-only" : "break-words"}>{label}</span>
        <input className={controlClass} {...input} {...control} />
      </label>
      {error}
    </div>
  );
}

export function TextArea({
  label,
  ...textarea
}: { label: string } & TextareaHTMLAttributes<HTMLTextAreaElement>) {
  const { control, error } = useFieldError(textarea);
  return (
    <div className="flex min-w-0 flex-col gap-1 text-sm">
      <label className="flex min-w-0 flex-col gap-1">
        <span className="break-words">{label}</span>
        <textarea
          className={controlClass}
          rows={4}
          {...textarea}
          {...control}
        />
      </label>
      {error}
    </div>
  );
}
