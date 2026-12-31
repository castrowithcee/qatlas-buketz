import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { AppPage } from "@/app/_ui/app-page";
import { workspaceRolesPath } from "@/lib/auth/routes";
import { requireRoles } from "../load";
import { RoleForm } from "../role-forms";
import { CopyRoleButton, RoleMenu } from "../role-list";

export const metadata: Metadata = { title: "Rolle – Qatlas One" };

export default async function RolePage({
  params,
}: {
  params: Promise<{ id: string; roleId: string }>;
}) {
  const { id, roleId } = await params;
  const { items, grantable } = await requireRoles(id);
  const role = items.find((it) => it.id === roleId);
  if (!role) notFound();
  const list = { href: workspaceRolesPath(id), label: "Rollen" };
  const shared = { workspaceId: id, roles: items, grantable };

  return (
    <AppPage
      title={role.name}
      crumb={list}
      back={list}
      menu={<RoleMenu {...shared} role={role} />}
    >
      {role.predefined && (
        <div className="flex flex-wrap items-center gap-3">
          <p className="text-muted text-sm">
            Vorgegebene Rolle, sie lässt sich nicht ändern.
          </p>
          <CopyRoleButton workspaceId={id} role={role} />
        </div>
      )}
      <RoleForm
        key={role.id}
        workspaceId={id}
        role={role}
        grantable={grantable}
      />
    </AppPage>
  );
}
