import type { ReactNode } from "react";
import { Button } from "./button";
import { Icon } from "./icons";

export { Field, TextArea } from "./field";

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
