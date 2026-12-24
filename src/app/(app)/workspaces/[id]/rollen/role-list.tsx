"use client";

import { useState } from "react";
import { Button } from "@/app/_ui/button";
import { DataTable } from "@/app/_ui/data-table";
import { Icon } from "@/app/_ui/icons";
import { Menu } from "@/app/_ui/menu";
import { Sheet } from "@/app/_ui/sheet";
import { workspaceRolePath } from "@/lib/auth/routes";
import type { Permission } from "@/lib/permissions/catalog";
import type { Role, RoleLevel } from "@/lib/roles";
import { CopyRoleForm, CreateRoleForm, DeleteRoleSheet } from "./role-forms";
import { description } from "./text";

/** The main action of the list. */
export function NewRoleButton({ workspaceId }: { workspaceId: string }) {
  const [open, setOpen] = useState(false);
  return (
    <span className="noscript:hidden">
      <Button look="primary" icon="plus" compact onClick={() => setOpen(true)}>
        Neue Rolle
      </Button>
      {open && (
        <Sheet title="Neue Rolle" footer={null} onClose={() => setOpen(false)}>
          <CreateRoleForm workspaceId={workspaceId} />
        </Sheet>
      )}
    </span>
  );
}

function CopySheet({
  workspaceId,
  role,
  onClose,
}: {
  workspaceId: string;
  role: Role;
  onClose: () => void;
}) {
  return (
    <Sheet title="Rolle kopieren" footer={null} onClose={onClose}>
      <CopyRoleForm workspaceId={workspaceId} role={role} />
    </Sheet>
  );
}

export function CopyRoleButton(props: { workspaceId: string; role: Role }) {
  const [open, setOpen] = useState(false);
  return (
    <span className="noscript:hidden">
      <Button icon="copy" onClick={() => setOpen(true)}>
        Als eigene Rolle kopieren
      </Button>
      {open && <CopySheet {...props} onClose={() => setOpen(false)} />}
    </span>
  );
}

type Shared = {
  workspaceId: string;
  /** All roles, from which a replacement is chosen. */
  roles: Role[];
  grantable: Permission[];
};

/** What can be done with a role, at its row and beside its heading. */
export function RoleMenu({
  workspaceId,
  roles,
  grantable,
  role,
}: Shared & { role: Role }) {
  const [open, setOpen] = useState<string | null>(null);
  const close = () => setOpen(null);
  return (
    <span className="noscript:hidden">
      <Menu
        look="quiet"
        label={`Aktionen für ${role.name}`}
        items={[
          {
            id: "copy",
            label: role.predefined
              ? "Als eigene Rolle kopieren…"
              : "Duplizieren…",
          },
          ...(role.canChange
            ? [{ id: "delete", label: "Rolle löschen…", danger: true }]
            : []),
        ]}
        onSelect={setOpen}
      />
      {open === "copy" && (
        <CopySheet workspaceId={workspaceId} role={role} onClose={close} />
      )}
      {open === "delete" && (
        <DeleteRoleSheet
          workspaceId={workspaceId}
          role={role}
          roles={roles}
          grantable={grantable}
          onClose={close}
        />
      )}
    </span>
  );
}

const assigned = (role: Role) =>
  role.level === "workspace"
    ? role.usage!.members
    : role.usage!.members + role.usage!.groups;

export function RoleTable({
  level,
  title,
  ...shared
}: Shared & { level: RoleLevel; title: string }) {
  const column = level === "workspace" ? "Personen" : "Vergeben";
  return (
    <DataTable<Role>
      label={title}
      rows={shared.roles.filter((role) => role.level === level)}
      name={(role) => role.name}
      href={(role) => workspaceRolePath(shared.workspaceId, role.id)}
      icon={(role) => (
        <Icon name={role.predefined ? "shield" : "shieldCheck"} />
      )}
      renderName={(role, usual) => (
        <span className="flex min-w-0 flex-col pb-1">
          {usual}
          <span className="pl-6 text-[0.8125rem] wrap-anywhere">
            {description(role)}
          </span>
        </span>
      )}
      subline={(role) =>
        level === "workspace"
          ? `${assigned(role)} ${assigned(role) === 1 ? "Person" : "Personen"}`
          : `${assigned(role)}-mal vergeben`
      }
      columns={[{ key: "usage", title: column, render: assigned }]}
      menu={(role) => <RoleMenu {...shared} role={role} />}
    />
  );
}
