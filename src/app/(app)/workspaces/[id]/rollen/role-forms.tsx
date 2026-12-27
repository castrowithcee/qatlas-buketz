"use client";

import {
  startTransition,
  useActionState,
  useId,
  useState,
  type FormEvent,
} from "react";
import { Button } from "@/app/_ui/button";
import { Check, Segmented, Select } from "@/app/_ui/choice";
import { ConfirmSheet } from "@/app/_ui/confirm-sheet";
import { Field, Notice, SubmitButton } from "@/app/_ui/form";
import { Sheet } from "@/app/_ui/sheet";
import type { Permission } from "@/lib/permissions/catalog";
import type { Role } from "@/lib/roles";
import { ROLE_NAME_MAX_LENGTH } from "@/lib/roles/rules";
import {
  changeRoleAction,
  createRoleAction,
  deleteRoleAction,
  type RoleState,
} from "./actions";
import { CHOICES, isUsed, permissionLabels, toggled, usageText } from "./text";

function NameField({ defaultValue }: { defaultValue?: string }) {
  return (
    <Field
      label="Name"
      name="name"
      defaultValue={defaultValue}
      autoComplete="off"
      required
      maxLength={ROLE_NAME_MAX_LENGTH}
    />
  );
}

export function CreateRoleForm({ workspaceId }: { workspaceId: string }) {
  const [state, action, pending] = useActionState(createRoleAction, null);
  return (
    <form action={action} className="flex flex-col gap-4">
      <input type="hidden" name="workspaceId" value={workspaceId} />
      <Segmented
        label="Ebene"
        name="level"
        options={[
          { id: "workspace", label: "Workspace" },
          { id: "place", label: "Projekte, Teamspaces und Bases" },
        ]}
        defaultValue={state?.entered?.level ?? "workspace"}
      />
      <NameField defaultValue={state?.entered?.name} />
      {state && <Notice tone={state.tone}>{state.message}</Notice>}
      <SubmitButton busy={pending}>Rolle anlegen</SubmitButton>
    </form>
  );
}

export function CopyRoleForm({
  workspaceId,
  role,
}: {
  workspaceId: string;
  role: Role;
}) {
  const [state, action, pending] = useActionState(createRoleAction, null);
  const suffix = " (Kopie)";
  return (
    <form action={action} className="flex flex-col gap-4">
      <input type="hidden" name="workspaceId" value={workspaceId} />
      <input type="hidden" name="sourceId" value={role.id} />
      <NameField
        defaultValue={
          state?.entered?.name ??
          role.name.slice(0, ROLE_NAME_MAX_LENGTH - suffix.length) + suffix
        }
      />
      <p className="text-muted text-sm wrap-anywhere">
        Die neue Rolle bekommt die Rechte von „{role.name}“ und hat noch
        niemand.
      </p>
      {state && <Notice tone={state.tone}>{state.message}</Notice>}
      <SubmitButton busy={pending}>Kopie anlegen</SubmitButton>
    </form>
  );
}

type Draft = { name: string; permissions: Permission[]; version: number };

/**
 * One button saves name and permissions together: a change applies at once to everybody who has the
 * role, and permissions that include each other only make sense as a whole.
 */
export function RoleForm({
  workspaceId,
  role,
  grantable,
}: {
  workspaceId: string;
  role: Role;
  grantable: Permission[];
}) {
  const id = useId();
  // Null while nothing was entered: then the form follows the page.
  const [draft, setDraft] = useState<Draft | null>(null);
  const [asked, setAsked] = useState<FormData | null>(null);
  const [state, action, pending] = useActionState(
    async (previous: RoleState, form: FormData) => {
      const answer = await changeRoleAction(previous, form);
      if (answer?.tone === "info") setDraft(null);
      else if (answer?.version !== undefined) {
        const { version } = answer;
        setDraft((kept) => kept && { ...kept, version });
      }
      return answer;
    },
    null,
  );
  const shown = draft ?? role;
  const edit = (change: Partial<Draft>) =>
    setDraft((kept) => ({ ...(kept ?? role), ...change }));
  const removed = role.permissions.filter(
    (it) => !shown.permissions.includes(it),
  );
  const locked = !role.canChange;

  function submit(event: FormEvent<HTMLFormElement>) {
    // Not as the action of the form: React would reset the checkboxes afterwards.
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    if (removed.length > 0 && isUsed(role.usage)) setAsked(form);
    else startTransition(() => action(form));
  }

  return (
    <form onSubmit={submit} className="flex flex-col gap-4">
      <input type="hidden" name="workspaceId" value={workspaceId} />
      <input type="hidden" name="roleId" value={role.id} />
      <input type="hidden" name="version" value={shown.version} />
      {shown.permissions.map((permission) => (
        <input
          key={permission}
          type="hidden"
          name="permission"
          value={permission}
        />
      ))}
      {!role.predefined && (
        <>
          <Field
            label="Name"
            name="name"
            value={shown.name}
            onChange={({ target }) => edit({ name: target.value })}
            disabled={locked}
            autoComplete="off"
            required
            maxLength={ROLE_NAME_MAX_LENGTH}
          />
          <p className="text-muted text-sm">
            {locked
              ? "Diese Rolle enthält Rechte, die du selbst nicht hast. Ändern kann sie ein Owner."
              : "Du kannst nur Rechte vergeben, die du selbst hast."}
          </p>
        </>
      )}
      <fieldset className="flex min-w-0 flex-col">
        <legend className="mb-1 text-base font-semibold">
          {role.level === "workspace"
            ? "Workspace"
            : "Projekte, Teamspaces und Bases"}
        </legend>
        {role.level === "place" && (
          <p className="text-muted mb-2 text-sm">
            Manche Rechte schließen andere ein, sie werden mit angehakt. Eigene
            Rollen sind im persönlichen Bereich und in Projekten und Bases darin
            nicht verfügbar.
          </p>
        )}
        {CHOICES[role.level].map(([permission, label]) => {
          const always = permission === "project.view";
          const missing = !grantable.includes(permission);
          const reason =
            locked || (!always && !missing)
              ? null
              : always
                ? "Gehört zu jeder Rolle."
                : "Dieses Recht hast du selbst nicht.";
          const reasonId = `${id}-${permission}`;
          return (
            <div
              key={permission}
              className="border-rule flex flex-col border-b py-1 first-of-type:border-t"
            >
              {permission === "personal.inspect" && (
                <h3 className="mt-4 mb-1 text-base font-semibold">Ausnahmen</h3>
              )}
              <Check
                checked={shown.permissions.includes(permission)}
                disabled={locked || always || missing}
                aria-describedby={reason ? reasonId : undefined}
                onChange={({ target }) =>
                  edit({
                    permissions: toggled(
                      shown.permissions,
                      permission,
                      target.checked,
                    ),
                  })
                }
              >
                <span className="font-semibold">{label}</span>
              </Check>
              {reason && (
                <p id={reasonId} className="text-muted pl-8 text-[0.8125rem]">
                  {reason}
                </p>
              )}
            </div>
          );
        })}
      </fieldset>
      {state && <Notice tone={state.tone}>{state.message}</Notice>}
      {!locked && (
        <div className="noscript:hidden">
          <Button type="submit" look="primary" disabled={pending || !draft}>
            Speichern
          </Button>
        </div>
      )}
      {asked && (
        <ConfirmSheet
          title="Rechte entziehen"
          confirm="Rechte entziehen"
          onClose={() => setAsked(null)}
          onConfirm={() => {
            startTransition(() => action(asked));
            setAsked(null);
          }}
        >
          Entzogen wird: {permissionLabels(role.level, removed).join(", ")}. Die
          Rolle haben: {usageText(role.level, role.usage!)}. Das gilt sofort für
          alle.
        </ConfirmSheet>
      )}
    </form>
  );
}

/** Asks before the role is deleted, and for its replacement if somebody has it. */
export function DeleteRoleSheet({
  workspaceId,
  role,
  roles,
  grantable,
  onClose,
}: {
  workspaceId: string;
  role: Role;
  roles: Role[];
  grantable: Permission[];
  onClose: () => void;
}) {
  const [state, action, pending] = useActionState(deleteRoleAction, null);
  const [replacement, setReplacement] = useState("");
  const formId = useId();
  const used = isUsed(role.usage);
  // For a role of a place the database decides where it may replace this one.
  const replacements = roles.filter(
    (it) =>
      it.id !== role.id &&
      it.level === role.level &&
      (it.level === "place" ||
        it.permissions.every((p) => grantable.includes(p))),
  );
  return (
    <Sheet
      title="Rolle löschen"
      onClose={onClose}
      footer={
        <>
          <Button onClick={onClose}>Abbrechen</Button>
          <Button type="submit" form={formId} look="danger" disabled={pending}>
            Löschen
          </Button>
        </>
      }
    >
      <form
        id={formId}
        className="flex flex-col gap-3"
        onSubmit={(event) => {
          event.preventDefault();
          const form = new FormData(event.currentTarget);
          startTransition(() => action(form));
        }}
      >
        <input type="hidden" name="workspaceId" value={workspaceId} />
        <input type="hidden" name="roleId" value={role.id} />
        <input type="hidden" name="version" value={role.version} />
        <p className="text-sm wrap-anywhere">
          „{role.name}“ wird gelöscht.{" "}
          {used
            ? `Betroffen: ${usageText(role.level, role.usage!)}. Sie bekommen sofort die Ersatzrolle.`
            : "Niemand hat sie."}
        </p>
        {used && (
          <Select
            label="Ersatzrolle"
            name="replacementId"
            options={replacements}
            empty="Bitte wählen"
            value={replacement}
            onChange={({ target }) => setReplacement(target.value)}
            required
          />
        )}
        {state && <Notice tone={state.tone}>{state.message}</Notice>}
      </form>
    </Sheet>
  );
}
