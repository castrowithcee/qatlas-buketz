"use client";

import { useActionState, useState } from "react";
import { Button } from "@/app/_ui/button";
import { Field, Notice, SubmitButton } from "@/app/_ui/form";
import { Sheet } from "@/app/_ui/sheet";
import { WorkspaceSetChoice } from "@/app/_ui/workspace-set-choice";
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
      {/* A refused form comes back with its choice. */}
      <WorkspaceSetChoice preset={state?.set ?? null} />
      {state && <Notice tone={state.tone}>{state.message}</Notice>}
      <SubmitButton busy={pending}>Workspace anlegen</SubmitButton>
    </form>
  );
}

/** The main action of the page. */
export function NewWorkspaceButton() {
  const [open, setOpen] = useState(false);
  return (
    <span className="noscript:hidden">
      <Button look="primary" icon="plus" compact onClick={() => setOpen(true)}>
        Workspace
      </Button>
      {open && (
        <Sheet
          title="Workspace anlegen"
          footer={null}
          onClose={() => setOpen(false)}
        >
          <WorkspaceForm />
        </Sheet>
      )}
    </span>
  );
}
