"use client";

import { useActionState } from "react";
import { Button } from "@/app/_ui/button";
import { Select } from "@/app/_ui/choice";
import { useDraft } from "@/app/_ui/draft";
import { Field, Notice } from "@/app/_ui/form";
import {
  AddPlaceMemberForms,
  PlaceRoleForm,
  RemovePlaceMemberForm,
} from "@/app/_ui/place-member-forms";
import {
  addMemberAction,
  archiveProjectAction,
  changeHistoryAccessAction,
  changeResponsibleGroupAction,
  changeRoleAction,
  changeSharingAction,
  prepareMemberAction,
  removeMemberAction,
  renameProjectAction,
} from "../../actions";

import type { ProjectHistoryAccess } from "@/lib/projects/history-access";
import type { ProjectSharing } from "@/lib/projects/sharing";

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
    {
      answer: state,
      unsaved:
        state?.entered === undefined ? null : { version, name: state.entered },
      fields: (next) => ({ name: [next.name] }),
    },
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
  const { shown, form } = useDraft<{ version: number; sharing: string }>(
    { version, sharing },
    {
      answer: state,
      unsaved:
        state?.entered === undefined
          ? null
          : { version, sharing: state.entered },
      fields: (next) => ({ sharing: [next.sharing] }),
    },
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

export function HistoryAccessForm({
  projectId,
  version,
  historyAccess,
}: {
  projectId: string;
  version: number;
  historyAccess: ProjectHistoryAccess;
}) {
  const [state, action, pending] = useActionState(
    changeHistoryAccessAction,
    null,
  );
  const { shown, form } = useDraft<{ version: number; historyAccess: string }>(
    { version, historyAccess },
    {
      answer: state,
      unsaved:
        state?.entered === undefined
          ? null
          : { version, historyAccess: state.entered },
      fields: (next) => ({ historyAccess: [next.historyAccess] }),
    },
  );
  return (
    <form {...form} action={action} className="flex flex-col gap-2">
      <input type="hidden" name="projectId" value={projectId} />
      <input type="hidden" name="version" value={shown.version} />
      <Select
        label="Wer Verlauf und frühere Fassungen sieht"
        name="historyAccess"
        defaultValue={shown.historyAccess}
        options={[
          { id: "editors", name: "Alle ab Bearbeiter" },
          { id: "managers", name: "Nur Verwalter" },
        ]}
      />
      <p className="text-muted text-sm">
        Bei „Nur Verwalter“ sehen alle anderen von den Änderungen an Aufgaben
        und Seiten nur das Datum der letzten Änderung.
      </p>
      {state && <Notice tone={state.tone}>{state.message}</Notice>}
      <Button type="submit" disabled={pending} className="text-sm">
        Speichern<span className="sr-only">: Verlauf</span>
      </Button>
    </form>
  );
}

/** `groups` are those with a role in the project. */
export function ResponsibleGroupForm({
  projectId,
  version,
  groupId,
  groups,
}: {
  projectId: string;
  version: number;
  /** Empty for none. */
  groupId: string;
  groups: { id: string; name: string }[];
}) {
  const [state, action, pending] = useActionState(
    changeResponsibleGroupAction,
    null,
  );
  const { shown, form } = useDraft(
    { version, groupId },
    {
      answer: state,
      unsaved:
        state?.entered === undefined
          ? null
          : { version, groupId: state.entered },
      fields: (next) => ({ responsibleGroupId: [next.groupId] }),
    },
  );
  return (
    <form {...form} action={action} className="flex flex-col gap-2">
      <input type="hidden" name="projectId" value={projectId} />
      <input type="hidden" name="version" value={shown.version} />
      <Select
        label="Verantwortliche Gruppe"
        name="responsibleGroupId"
        defaultValue={shown.groupId}
        options={groups}
        empty="Keine"
      />
      <p className="text-muted text-sm">
        Wer die verantwortliche Gruppe leitet, verwaltet das Projekt. Zur Wahl
        stehen die Gruppen mit einer Rolle im Projekt.
      </p>
      {state && <Notice tone={state.tone}>{state.message}</Notice>}
      <Button type="submit" disabled={pending} className="text-sm">
        Speichern<span className="sr-only">: Verantwortliche Gruppe</span>
      </Button>
    </form>
  );
}

export function AddMemberForms({ projectId }: { projectId: string }) {
  return (
    <AddPlaceMemberForms
      place={{ projectId }}
      roleLabel="Rolle im Projekt"
      prepare={prepareMemberAction}
      add={addMemberAction}
    />
  );
}

export function ChangeRoleForm(props: {
  projectId: string;
  userId: string;
  roleId: string;
  roles: { id: string; name: string }[];
}) {
  const { projectId, ...member } = props;
  return (
    <PlaceRoleForm
      place={{ projectId }}
      {...member}
      action={changeRoleAction}
    />
  );
}

export function RemoveMemberForm({
  projectId,
  userId,
}: {
  projectId: string;
  userId: string;
}) {
  return (
    <RemovePlaceMemberForm
      place={{ projectId }}
      userId={userId}
      action={removeMemberAction}
    />
  );
}
