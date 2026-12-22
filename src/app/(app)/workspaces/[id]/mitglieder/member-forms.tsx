"use client";

import { useActionState } from "react";
import { Button } from "@/app/_ui/button";
import { Select } from "@/app/_ui/choice";
import { useDraft } from "@/app/_ui/draft";
import { Field, Notice, SubmitButton } from "@/app/_ui/form";
import {
  addMemberAction,
  changeRoleAction,
  removeMemberAction,
} from "./actions";

type Role = { id: string; name: string };

export function AddMemberForm({
  workspaceId,
  roles,
}: {
  workspaceId: string;
  roles: Role[];
}) {
  const [state, action, pending] = useActionState(addMemberAction, null);
  return (
    <form action={action} className="flex flex-col gap-4">
      <input type="hidden" name="workspaceId" value={workspaceId} />
      <Field
        label="E-Mail"
        name="email"
        type="email"
        autoComplete="off"
        required
      />
      <Field
        label="Name (nur für neue Konten, optional)"
        name="name"
        autoComplete="off"
        maxLength={200}
      />
      {/* The first role has the fewest permissions and is therefore the default. */}
      <Select
        label="Rolle"
        name="roleId"
        options={roles}
        defaultValue={roles[0]?.id}
      />
      {state && <Notice tone={state.tone}>{state.message}</Notice>}
      <SubmitButton busy={pending}>Hinzufügen</SubmitButton>
    </form>
  );
}

export function ChangeRoleForm({
  workspaceId,
  userId,
  roleId,
  roles,
}: {
  workspaceId: string;
  userId: string;
  roleId: string;
  roles: Role[];
}) {
  const [state, action, pending] = useActionState(changeRoleAction, null);
  const { shown, form } = useDraft(roleId, {
    answer: state,
    fields: (next) => ({ roleId: [next] }),
  });
  return (
    <form
      {...form}
      action={action}
      className="flex flex-wrap items-center gap-2"
    >
      <input type="hidden" name="workspaceId" value={workspaceId} />
      <input type="hidden" name="userId" value={userId} />
      <Select
        label="Rolle"
        hideLabel
        name="roleId"
        options={roles}
        defaultValue={shown}
      />
      <Button type="submit" disabled={pending} className="text-sm">
        Ändern
      </Button>
      {state && <Notice tone={state.tone}>{state.message}</Notice>}
    </form>
  );
}

export function RemoveMemberForm({
  workspaceId,
  userId,
}: {
  workspaceId: string;
  userId: string;
}) {
  const [state, action, pending] = useActionState(removeMemberAction, null);
  return (
    <form action={action} className="flex flex-col gap-1">
      <input type="hidden" name="workspaceId" value={workspaceId} />
      <input type="hidden" name="userId" value={userId} />
      <Button type="submit" disabled={pending} className="self-start text-sm">
        Entfernen
      </Button>
      {state && <Notice tone={state.tone}>{state.message}</Notice>}
    </form>
  );
}
