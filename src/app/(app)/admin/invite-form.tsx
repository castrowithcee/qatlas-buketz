"use client";

import { useActionState } from "react";
import { Field, Notice, SubmitButton } from "@/app/_ui/form";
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
