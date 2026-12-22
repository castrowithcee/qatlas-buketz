"use client";

import { useActionState } from "react";
import { Field, Notice, SubmitButton } from "@/app/_ui/form";
import { createWorkspaceAction } from "./actions";

export function WorkspaceForm() {
  const [state, action, pending] = useActionState(createWorkspaceAction, null);
  return (
    <form action={action} className="flex flex-col gap-4">
      <Field
        label="Name"
        name="workspaceName"
        autoComplete="off"
        maxLength={100}
        required
      />
      <Field
        label="E-Mail des ersten Owners"
        name="ownerEmail"
        type="email"
        autoComplete="off"
        required
      />
      {state && <Notice tone={state.tone}>{state.message}</Notice>}
      <SubmitButton busy={pending}>Workspace anlegen</SubmitButton>
    </form>
  );
}
