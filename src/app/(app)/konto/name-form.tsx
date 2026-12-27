"use client";

import { useActionState } from "react";
import { useDraft } from "@/app/_ui/draft";
import { Field, Notice, SubmitButton } from "@/app/_ui/form";
import { renameAccountAction } from "./actions";

export function NameForm({
  name,
  maxLength,
}: {
  name: string;
  maxLength: number;
}) {
  const [state, action, busy] = useActionState(renameAccountAction, null);
  const { shown, form } = useDraft(name, {
    answer: state,
    unsaved: state?.entered,
    fields: (entered) => ({ name: [entered] }),
  });
  return (
    <form {...form} action={action} className="flex flex-col gap-3">
      <Field
        label="Name"
        hideLabel
        name="name"
        defaultValue={shown}
        autoComplete="name"
        maxLength={maxLength}
        required
      />
      {state && <Notice tone={state.tone}>{state.message}</Notice>}
      <div>
        <SubmitButton busy={busy}>Name speichern</SubmitButton>
      </div>
    </form>
  );
}
