"use client";

import { useActionState } from "react";
import type { PlaceRole } from "@/lib/places";
import { Button } from "./button";
import { Select } from "./choice";
import { useDraft } from "./draft";
import { Notice, SubmitButton } from "./form";
import {
  addPlaceGroupAction,
  changePlaceGroupAction,
  preparePlaceGroupAction,
  removePlaceGroupAction,
} from "./place-group-actions";

/** The hidden inputs that name the place. */
type Place = Record<string, string>;

function Hidden({ values }: { values: Record<string, string | number> }) {
  return Object.entries(values).map(([name, value]) => (
    <input key={name} type="hidden" name={name} value={value} />
  ));
}

/** Two steps: choose a group and show how many get access, then confirm with a role. */
export function AddPlaceGroupForms({
  place,
  roleLabel,
  candidates,
}: {
  place: Place;
  roleLabel: string;
  candidates: { id: string; name: string }[];
}) {
  const [prepared, prepare, preparing] = useActionState(
    preparePlaceGroupAction,
    null,
  );
  const [added, add, adding] = useActionState(addPlaceGroupAction, null);
  const candidate =
    prepared?.tone === "confirm" &&
    candidates.some(({ id }) => id === prepared.groupId)
      ? prepared
      : null;
  return (
    <div className="flex flex-col gap-4">
      {candidates.length === 0 ? (
        <p className="text-muted text-sm">
          Es gibt keine weitere Gruppe, die du hinzufügen kannst.
        </p>
      ) : (
        <form action={prepare} className="flex flex-col gap-4">
          <Hidden values={place} />
          <Select
            label="Gruppe"
            name="groupId"
            options={candidates}
            empty="Bitte wählen"
            required
          />
          {prepared && prepared.tone !== "confirm" && (
            <Notice tone={prepared.tone}>{prepared.message}</Notice>
          )}
          <SubmitButton busy={preparing}>Prüfen</SubmitButton>
        </form>
      )}
      {candidate && (
        <form
          key={candidate.groupId}
          action={add}
          className="border-line rounded-box flex flex-col gap-4 border p-3"
        >
          <Hidden values={{ ...place, groupId: candidate.groupId }} />
          <Notice>{candidate.message}</Notice>
          {/* The first role has the fewest permissions and is therefore the default. */}
          <Select
            label={roleLabel}
            name="roleId"
            options={candidate.roles}
            defaultValue={candidate.roles[0]?.id}
          />
          <SubmitButton busy={adding}>Zugriff bestätigen</SubmitButton>
        </form>
      )}
      {added && <Notice tone={added.tone}>{added.message}</Notice>}
    </div>
  );
}

export function PlaceGroupRoleForm({
  place,
  group,
  roles,
}: {
  place: Place;
  group: { id: string; name: string; roleId: string; version: number };
  roles: PlaceRole[];
}) {
  const [state, action, pending] = useActionState(changePlaceGroupAction, null);
  const { shown, form } = useDraft(
    { roleId: group.roleId, version: group.version },
    { answer: state, fields: (next) => ({ roleId: [next.roleId] }) },
  );
  return (
    <form
      {...form}
      action={action}
      className="flex flex-wrap items-center gap-2"
    >
      <Hidden
        values={{ ...place, groupId: group.id, version: shown.version }}
      />
      <Select
        label={`Rolle der Gruppe ${group.name}`}
        hideLabel
        name="roleId"
        options={roles}
        defaultValue={shown.roleId}
      />
      <Button type="submit" disabled={pending} className="text-sm">
        Ändern<span className="sr-only">: {group.name}</span>
      </Button>
      {state && <Notice tone={state.tone}>{state.message}</Notice>}
    </form>
  );
}

export function RemovePlaceGroupForm({
  place,
  group,
}: {
  place: Place;
  group: { id: string; name: string; version: number };
}) {
  const [state, action, pending] = useActionState(removePlaceGroupAction, null);
  return (
    <form action={action} className="flex flex-col gap-1">
      <Hidden
        values={{ ...place, groupId: group.id, version: group.version }}
      />
      <Button type="submit" disabled={pending} className="self-start text-sm">
        Entfernen<span className="sr-only">: {group.name}</span>
      </Button>
      {state && <Notice tone={state.tone}>{state.message}</Notice>}
    </form>
  );
}
