"use client";

import { useActionState } from "react";
import { Field, Notice, SubmitButton } from "../../../_ui/form";
import {
  addMemberAction,
  changeRoleAction,
  removeMemberAction,
} from "./actions";

type Role = { id: string; name: string };

const selectClass = "border-line bg-bg rounded-md border px-3 py-2 text-base";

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
      <label className="flex flex-col gap-1 text-sm">
        <span>Rolle</span>
        {/* The first role has the fewest permissions and is therefore the default. */}
        <select
          name="roleId"
          className={selectClass}
          defaultValue={roles[0]?.id}
        >
          {roles.map((role) => (
            <option key={role.id} value={role.id}>
              {role.name}
            </option>
          ))}
        </select>
      </label>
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
  return (
    <form action={action} className="flex flex-wrap items-center gap-2">
      <input type="hidden" name="workspaceId" value={workspaceId} />
      <input type="hidden" name="userId" value={userId} />
      <select
        name="roleId"
        aria-label="Rolle"
        className={selectClass}
        defaultValue={roleId}
      >
        {roles.map((role) => (
          <option key={role.id} value={role.id}>
            {role.name}
          </option>
        ))}
      </select>
      <button
        type="submit"
        disabled={pending}
        className="border-line rounded-md border px-3 py-2 text-sm disabled:opacity-60"
      >
        Ändern
      </button>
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
      <button
        type="submit"
        disabled={pending}
        className="border-line self-start rounded-md border px-3 py-2 text-sm disabled:opacity-60"
      >
        Entfernen
      </button>
      {state && <Notice tone={state.tone}>{state.message}</Notice>}
    </form>
  );
}
