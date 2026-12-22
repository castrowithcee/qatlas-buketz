"use client";

import { useActionState } from "react";
import { Button } from "@/app/_ui/button";
import { Select } from "@/app/_ui/choice";
import { useDraft } from "@/app/_ui/draft";
import { Field, Notice, SubmitButton } from "@/app/_ui/form";
import {
  addMemberAction,
  archiveProjectAction,
  changeRoleAction,
  changeSharingAction,
  prepareMemberAction,
  removeMemberAction,
  renameProjectAction,
} from "../../actions";

import type { ProjectSharing } from "@/lib/projects/sharing";

type Role = { id: string; name: string };

export function RenameProjectForm({
  projectId,
  version,
  name,
}: {
  projectId: string;
  version: number;
  name: string;
}) {
  const [state, action, pending] = useActionState(renameProjectAction, null);
  const { shown, form } = useDraft(
    { version, name },
    { answer: state, fields: (next) => ({ name: [next.name] }) },
  );
  return (
    <form {...form} action={action} className="flex flex-col gap-2">
      <input type="hidden" name="projectId" value={projectId} />
      <input type="hidden" name="version" value={shown.version} />
      <Field
        label="Name"
        name="name"
        defaultValue={shown.name}
        required
        maxLength={100}
      />
      {state && <Notice tone={state.tone}>{state.message}</Notice>}
      <Button type="submit" disabled={pending} className="text-sm">
        Umbenennen
      </Button>
    </form>
  );
}

export function ArchiveProjectForm({
  projectId,
  version,
}: {
  projectId: string;
  version: number;
}) {
  const [state, action, pending] = useActionState(archiveProjectAction, null);
  return (
    <form action={action} className="flex flex-col gap-2">
      <input type="hidden" name="projectId" value={projectId} />
      <input type="hidden" name="version" value={version} />
      {state && <Notice tone={state.tone}>{state.message}</Notice>}
      <Button type="submit" disabled={pending} className="text-sm">
        Archivieren
      </Button>
    </form>
  );
}

export function SharingForm({
  projectId,
  version,
  sharing,
}: {
  projectId: string;
  version: number;
  sharing: ProjectSharing;
}) {
  const [state, action, pending] = useActionState(changeSharingAction, null);
  const { shown, form } = useDraft(
    { version, sharing },
    { answer: state, fields: (next) => ({ sharing: [next.sharing] }) },
  );
  return (
    <form {...form} action={action} className="flex flex-col gap-2">
      <input type="hidden" name="projectId" value={projectId} />
      <input type="hidden" name="version" value={shown.version} />
      <Select
        label="Wer Aufgaben mit anderen Projekten teilt"
        name="sharing"
        defaultValue={shown.sharing}
        options={[
          { id: "editors", name: "Alle, die Aufgaben bearbeiten" },
          { id: "managers", name: "Nur Verwalter" },
        ]}
      />
      {state && <Notice tone={state.tone}>{state.message}</Notice>}
      <Button type="submit" disabled={pending} className="text-sm">
        Speichern
      </Button>
    </form>
  );
}

/** Two steps: look the person up and show who gets access, then confirm with a role. */
export function AddMemberForms({ projectId }: { projectId: string }) {
  const [prepared, prepare, preparing] = useActionState(
    prepareMemberAction,
    null,
  );
  const [added, add, adding] = useActionState(addMemberAction, null);
  const candidate = prepared?.tone === "confirm" ? prepared : null;
  return (
    <div className="flex flex-col gap-4">
      <form action={prepare} className="flex flex-col gap-4">
        <input type="hidden" name="projectId" value={projectId} />
        <Field
          label="E-Mail eines Workspace-Mitglieds"
          name="email"
          type="email"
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
        <form
          action={add}
          className="border-line rounded-box flex flex-col gap-4 border p-3"
        >
          <input type="hidden" name="projectId" value={projectId} />
          <input
            type="hidden"
            name="userId"
            value={candidate.candidate.userId}
          />
          <Notice>{candidate.message}</Notice>
          <Select
            label="Rolle im Projekt"
            name="roleId"
            options={candidate.roles}
            defaultValue={candidate.candidate.defaultRoleId}
          />
          <SubmitButton busy={adding}>Zugriff bestätigen</SubmitButton>
        </form>
      )}
      {added && <Notice tone={added.tone}>{added.message}</Notice>}
    </div>
  );
}

export function ChangeRoleForm({
  projectId,
  userId,
  roleId,
  roles,
}: {
  projectId: string;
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
      <input type="hidden" name="projectId" value={projectId} />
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
  projectId,
  userId,
}: {
  projectId: string;
  userId: string;
}) {
  const [state, action, pending] = useActionState(removeMemberAction, null);
  return (
    <form action={action} className="flex flex-col gap-1">
      <input type="hidden" name="projectId" value={projectId} />
      <input type="hidden" name="userId" value={userId} />
      <Button type="submit" disabled={pending} className="self-start text-sm">
        Entfernen
      </Button>
      {state && <Notice tone={state.tone}>{state.message}</Notice>}
    </form>
  );
}
