"use client";

import { useActionState, useState } from "react";
import type { AddCandidate, PlaceRole } from "@/lib/places";
import { Button } from "./button";
import { Select } from "./choice";
import { useDraft } from "./draft";
import { Field, Notice, SubmitButton } from "./form";

// The member forms of every kind of place. `place` holds the hidden inputs that name the place,
// the actions belong to its kind.

export type MemberState = {
  tone: "info" | "error";
  message: string;
  /** The email address entered or the role chosen, kept in the form after a refusal. */
  entered?: string;
  enteredRole?: string;
} | null;
export type PrepareMemberState =
  | MemberState
  | {
      tone: "confirm";
      message: string;
      candidate: AddCandidate;
      roles: PlaceRole[];
    };

type Place = Record<string, string>;
type Action<State> = (previous: State, form: FormData) => Promise<State>;

function PlaceInputs({ place }: { place: Place }) {
  return Object.entries(place).map(([name, value]) => (
    <input key={name} type="hidden" name={name} value={value} />
  ));
}

/** Two steps: look the person up and show who gets access, then confirm with a role. */
export function AddPlaceMemberForms({
  place,
  roleLabel,
  prepare: prepareAction,
  add: addAction,
}: {
  place: Place;
  roleLabel: string;
  prepare: Action<PrepareMemberState>;
  add: Action<MemberState>;
}) {
  const [prepared, prepare, preparing] = useActionState<
    PrepareMemberState,
    FormData
  >(prepareAction, null);
  const [added, add, adding] = useActionState<MemberState, FormData>(
    addAction,
    null,
  );
  const candidate = prepared?.tone === "confirm" ? prepared : null;
  const { shown, form } = useDraft("", {
    answer: prepared,
    unsaved: candidate ? null : (prepared as MemberState)?.entered,
    fields: (next) => ({ email: [next] }),
  });
  return (
    <div className="flex flex-col gap-4">
      <form {...form} action={prepare} className="flex flex-col gap-4">
        <PlaceInputs place={place} />
        <Field
          label="E-Mail eines Workspace-Mitglieds"
          name="email"
          type="email"
          defaultValue={shown}
          autoComplete="off"
          required
        />
        {prepared && !candidate && (
          <Notice tone={prepared.tone as "info" | "error"}>
            {prepared.message}
          </Notice>
        )}
        <SubmitButton busy={preparing}>Prüfen</SubmitButton>
      </form>
      {candidate && (
        <ConfirmAccessForm
          key={candidate.candidate.userId}
          hidden={{ ...place, userId: candidate.candidate.userId }}
          message={candidate.message}
          roleLabel={roleLabel}
          roles={candidate.roles}
          defaultRoleId={candidate.candidate.defaultRoleId}
          action={add}
          busy={adding}
          answer={added}
        />
      )}
      {added && <Notice tone={added.tone}>{added.message}</Notice>}
    </div>
  );
}

/** Step two of adding a person or group. */
export function ConfirmAccessForm({
  hidden,
  message,
  roleLabel,
  roles,
  defaultRoleId,
  action,
  busy,
  answer,
}: {
  hidden: Record<string, string>;
  message: string;
  roleLabel: string;
  roles: PlaceRole[];
  defaultRoleId: string;
  action: (form: FormData) => void;
  busy: boolean;
  answer: { enteredRole?: string } | null;
}) {
  // An answer from before belongs to somebody else.
  const [before] = useState(answer);
  const { shown, form } = useDraft(defaultRoleId, {
    answer,
    unsaved: answer === before ? null : answer?.enteredRole,
    fields: (next) => ({ roleId: [next] }),
  });
  return (
    <form
      {...form}
      action={action}
      className="border-line rounded-box flex flex-col gap-4 border p-3"
    >
      <PlaceInputs place={hidden} />
      <Notice>{message}</Notice>
      <Select
        label={roleLabel}
        name="roleId"
        options={roles}
        defaultValue={shown}
      />
      <SubmitButton busy={busy}>Zugriff bestätigen</SubmitButton>
    </form>
  );
}

export function PlaceRoleForm({
  place,
  userId,
  roleId,
  roles,
  action: changeRole,
}: {
  place: Place;
  userId: string;
  roleId: string;
  roles: PlaceRole[];
  action: Action<MemberState>;
}) {
  const [state, action, pending] = useActionState<MemberState, FormData>(
    changeRole,
    null,
  );
  const { shown, form } = useDraft(roleId, {
    answer: state,
    unsaved: state?.enteredRole,
    fields: (next) => ({ roleId: [next] }),
  });
  return (
    <form
      {...form}
      action={action}
      className="flex flex-wrap items-center gap-2"
    >
      <PlaceInputs place={place} />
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

export function RemovePlaceMemberForm({
  place,
  userId,
  action: remove,
}: {
  place: Place;
  userId: string;
  action: Action<MemberState>;
}) {
  const [state, action, pending] = useActionState<MemberState, FormData>(
    remove,
    null,
  );
  return (
    <form action={action} className="flex flex-col gap-1">
      <PlaceInputs place={place} />
      <input type="hidden" name="userId" value={userId} />
      <Button type="submit" disabled={pending} className="self-start text-sm">
        Entfernen
      </Button>
      {state && <Notice tone={state.tone}>{state.message}</Notice>}
    </form>
  );
}
