import type {
  InputHTMLAttributes,
  ReactNode,
  TextareaHTMLAttributes,
} from "react";
import { Button } from "./button";
import { controlClass } from "./choice";
import { Icon } from "./icons";

export function Shell({
  title,
  children,
}: {
  title: string;
  children: ReactNode;
}) {
  return (
    <main className="mx-auto flex min-h-dvh max-w-sm flex-col justify-center gap-6 p-6">
      <h1 className="text-2xl font-semibold break-words">{title}</h1>
      {children}
    </main>
  );
}

export function Field({
  label,
  hideLabel,
  ...input
}: {
  label: string;
  /** For an input whose name already stands beside it. */
  hideLabel?: boolean;
} & InputHTMLAttributes<HTMLInputElement>) {
  return (
    <label className="flex min-w-0 flex-col gap-1 text-sm">
      <span className={hideLabel ? "sr-only" : "break-words"}>{label}</span>
      <input className={controlClass} {...input} />
    </label>
  );
}

export function TextArea({
  label,
  ...textarea
}: { label: string } & TextareaHTMLAttributes<HTMLTextAreaElement>) {
  return (
    <label className="flex min-w-0 flex-col gap-1 text-sm">
      <span className="break-words">{label}</span>
      <textarea className={controlClass} rows={4} {...textarea} />
    </label>
  );
}

export function SubmitButton({
  busy,
  children,
}: {
  busy: boolean;
  children: ReactNode;
}) {
  return (
    <Button type="submit" look="primary" disabled={busy}>
      {children}
    </Button>
  );
}

/** For browsers without JavaScript, where nothing else offers to save. */
export function NoScriptSubmit() {
  return (
    <div className="hidden noscript:block">
      <button type="submit" className="underline">
        Speichern
      </button>
    </div>
  );
}

export function Notice({
  tone = "info",
  children,
}: {
  tone?: "info" | "error";
  children: ReactNode;
}) {
  const error = tone === "error";
  return (
    <p
      role={error ? "alert" : "status"}
      className={
        error
          ? "bg-negative-soft text-negative rounded-box flex items-start gap-2 p-3 text-sm"
          : "text-sm"
      }
    >
      {error && <Icon name="warning" className="mt-0.5 size-4" />}
      {error ? (
        <span className="min-w-0 break-words">{children}</span>
      ) : (
        children
      )}
    </p>
  );
}
