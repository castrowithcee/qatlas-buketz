"use client";

import { useActionState, useState } from "react";
import { Button } from "@/app/_ui/button";
import { Field, Notice, SubmitButton } from "@/app/_ui/form";
import { Sheet } from "@/app/_ui/sheet";
import { inviteAccount } from "./actions";

export function InviteForm() {
  const [state, action, pending] = useActionState(inviteAccount, null);
  return (
    <form action={action} className="flex flex-col gap-4">
      <Field
        label="E-Mail"
        name="email"
        type="email"
        autoComplete="off"
        required
      />
      <Field
        label="Name (optional)"
        name="name"
        autoComplete="off"
        maxLength={200}
      />
      {state && <Notice tone={state.tone}>{state.message}</Notice>}
      <SubmitButton busy={pending}>Einladen</SubmitButton>
    </form>
  );
}

/** The main action of the page. */
export function InviteButton() {
  const [open, setOpen] = useState(false);
  return (
    <span className="noscript:hidden">
      <Button
        look="primary"
        icon="userPlus"
        compact
        onClick={() => setOpen(true)}
      >
        Einladen
      </Button>
      {open && (
        <Sheet title="Einladen" footer={null} onClose={() => setOpen(false)}>
          <InviteForm />
        </Sheet>
      )}
    </span>
  );
}
