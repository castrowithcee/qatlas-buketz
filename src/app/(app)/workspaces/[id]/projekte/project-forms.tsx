"use client";

import { useActionState } from "react";
import { Field, Notice, SubmitButton } from "@/app/_ui/form";
import { createProjectAction } from "./actions";

export function CreateProjectForm({ workspaceId }: { workspaceId: string }) {
  const [state, action, pending] = useActionState(createProjectAction, null);
  return (
    <form action={action} className="flex flex-col gap-4">
      <input type="hidden" name="workspaceId" value={workspaceId} />
      <Field
        label="Name"
        name="name"
        defaultValue={state?.entered}
        required
        maxLength={100}
      />
      {state && <Notice tone={state.tone}>{state.message}</Notice>}
      <SubmitButton busy={pending}>Projekt anlegen</SubmitButton>
    </form>
  );
}
