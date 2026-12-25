"use client";

import { useId, useState, type FormEvent, type ReactNode } from "react";
import { Button } from "./button";
import { Notice } from "./form";
import { Sheet } from "./sheet";

/** A sheet with one form. Sending waits for the answer before. */
export function FormSheet({
  title,
  submit,
  look = "primary",
  ready = true,
  error,
  onSend,
  onClose,
  children,
}: {
  title: string;
  /** Null: there is nothing to send. */
  submit: string | null;
  /** Of the button that sends. */
  look?: "primary" | "danger";
  /** False: something is still missing to send it. */
  ready?: boolean;
  error: string | undefined;
  onSend: (form: FormData) => Promise<void>;
  onClose: () => void;
  children: ReactNode;
}) {
  const id = useId();
  const [busy, setBusy] = useState(false);
  async function send(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    await onSend(new FormData(event.currentTarget));
    setBusy(false);
  }
  return (
    <Sheet
      title={title}
      onClose={onClose}
      footer={
        <>
          <Button onClick={onClose}>Abbrechen</Button>
          {submit && (
            // Not disabled while it waits: that would lose the focus.
            <Button
              type="submit"
              form={id}
              look={look}
              aria-busy={busy}
              disabled={!ready}
            >
              {busy ? "Wird gesendet…" : submit}
            </Button>
          )}
        </>
      }
    >
      {error && <Notice tone="error">{error}</Notice>}
      <form id={id} onSubmit={send} className="flex flex-col gap-4 text-sm">
        {children}
      </form>
    </Sheet>
  );
}
