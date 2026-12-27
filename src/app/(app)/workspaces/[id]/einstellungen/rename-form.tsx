"use client";

import { useActionState } from "react";
import { useDraft } from "@/app/_ui/draft";
import { Field, Notice, SubmitButton } from "@/app/_ui/form";
import { WORKSPACE_NAME_MAX_LENGTH } from "@/lib/workspaces/name";

type Entered = { name: string; version: number };

export type RenameFormState = {
  tone: "info" | "error";
  message: string;
  /** What was not saved, to stay in the form. */
  entered?: Entered;
} | null;

export function RenameForm({
  action,
  name,
  version,
}: {
  action: (
    previous: RenameFormState,
    form: FormData,
  ) => Promise<RenameFormState>;
  name: string;
  version: number;
}) {
  const [state, submit, pending] = useActionState(action, null);
  const { shown, form } = useDraft<Entered>(
    { name, version },
    {
      answer: state,
      unsaved: state?.entered,
      fields: (entered) => ({ name: [entered.name] }),
    },
  );
  return (
    <form {...form} action={submit} className="flex flex-col gap-3">
      <input type="hidden" name="version" value={shown.version} />
      <Field
        label="Name des Workspace"
        hideLabel
        name="name"
        defaultValue={shown.name}
        autoComplete="off"
        maxLength={WORKSPACE_NAME_MAX_LENGTH}
        required
      />
      {state && <Notice tone={state.tone}>{state.message}</Notice>}
      <SubmitButton busy={pending}>Umbenennen</SubmitButton>
    </form>
  );
}
