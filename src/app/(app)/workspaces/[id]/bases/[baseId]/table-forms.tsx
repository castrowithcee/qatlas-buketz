"use client";

import { useActionState } from "react";
import { Field, Notice, SubmitButton } from "@/app/_ui/form";
import { BASE_NAME_MAX_LENGTH } from "@/lib/bases/rules";
import { createTableAction } from "../actions";

/** For the empty state of a base. */
export function CreateTableForm({
  workspaceId,
  baseId,
}: {
  workspaceId: string;
  baseId: string;
}) {
  const [state, action, pending] = useActionState(createTableAction, null);
  return (
    <form action={action} className="flex w-full flex-col gap-2">
      <input type="hidden" name="workspaceId" value={workspaceId} />
      <input type="hidden" name="baseId" value={baseId} />
      <Field
        label="Name der neuen Tabelle"
        name="name"
        defaultValue={state?.entered?.name}
        autoComplete="off"
        required
        maxLength={BASE_NAME_MAX_LENGTH}
      />
      {state && <Notice tone={state.tone}>{state.message}</Notice>}
      <span>
        <SubmitButton busy={pending}>Tabelle anlegen</SubmitButton>
      </span>
    </form>
  );
}
