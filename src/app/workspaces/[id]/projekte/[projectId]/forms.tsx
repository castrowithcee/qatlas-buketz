"use client";

import { useActionState } from "react";
import { Field, Notice, SubmitButton } from "../../../../_ui/form";
import {
  addMemberAction,
  archiveProjectAction,
  changeRoleAction,
  changeSharingAction,
  prepareMemberAction,
  removeMemberAction,
  renameProjectAction,
} from "../actions";

import type { ProjectSharing } from "@/lib/projects/sharing";

type Role = { id: string; name: string };

const selectClass = "border-line bg-bg rounded-md border px-3 py-2 text-base";
const smallButton =
  "border-line rounded-md border px-3 py-2 text-sm disabled:opacity-60";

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
  return (
    <form action={action} className="flex flex-col gap-2">
      <input type="hidden" name="projectId" value={projectId} />
      <input type="hidden" name="version" value={version} />
      <Field
        label="Name"
        name="name"
        defaultValue={name}
        required
        maxLength={100}
      />
      {state && <Notice tone={state.tone}>{state.message}</Notice>}
      <button type="submit" disabled={pending} className={smallButton}>
        Umbenennen
      </button>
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
      <button type="submit" disabled={pending} className={smallButton}>
        Archivieren
      </button>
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
  return (
    <form action={action} className="flex flex-col gap-2">
      <input type="hidden" name="projectId" value={projectId} />
      <input type="hidden" name="version" value={version} />
      <label className="flex flex-col gap-1 text-sm">
        <span>Wer Aufgaben mit anderen Projekten teilt</span>
        <select
          key={sharing}
          name="sharing"
          className={selectClass}
          defaultValue={sharing}
        >
          <option value="editors">Alle, die Aufgaben bearbeiten</option>
          <option value="managers">Nur Verwalter</option>
        </select>
      </label>
      {state && <Notice tone={state.tone}>{state.message}</Notice>}
      <button type="submit" disabled={pending} className={smallButton}>
        Speichern
      </button>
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
          className="border-line flex flex-col gap-4 rounded-md border p-3"
        >
          <input type="hidden" name="projectId" value={projectId} />
          <input
            type="hidden"
            name="userId"
            value={candidate.candidate.userId}
          />
          <Notice>{candidate.message}</Notice>
          <label className="flex flex-col gap-1 text-sm">
            <span>Rolle im Projekt</span>
            <select
              name="roleId"
              className={selectClass}
              defaultValue={candidate.candidate.defaultRoleId}
            >
              {candidate.roles.map((role) => (
                <option key={role.id} value={role.id}>
                  {role.name}
                </option>
              ))}
            </select>
          </label>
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
  return (
    <form action={action} className="flex flex-wrap items-center gap-2">
      <input type="hidden" name="projectId" value={projectId} />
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
      <button type="submit" disabled={pending} className={smallButton}>
        Ändern
      </button>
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
      <button
        type="submit"
        disabled={pending}
        className={`${smallButton} self-start`}
      >
        Entfernen
      </button>
      {state && <Notice tone={state.tone}>{state.message}</Notice>}
    </form>
  );
}
