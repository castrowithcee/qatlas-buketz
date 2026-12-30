import type { Metadata } from "next";
import { AppPage } from "@/app/_ui/app-page";
import { requireRoles } from "./load";
import { NewRoleButton, RoleList } from "./role-list";
import { ordered } from "./text";

export const metadata: Metadata = { title: "Rollen – Qatlas One" };

const SECTIONS = [
  { level: "workspace", title: "Rollen im Workspace" },
  { level: "place", title: "Rollen an Projekten, Teamspaces und Bases" },
] as const;

export default async function RolesPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  const { items, grantable } = await requireRoles(id);

  return (
    <AppPage title="Rollen" action={<NewRoleButton workspaceId={id} />}>
      <p className="text-muted text-sm">
        Rollen im Workspace regeln die Verwaltung. Was jemand lesen und
        bearbeiten darf, regeln die Rollen an Projekten, Teamspaces und Bases.
        Sie werden dort vergeben.
      </p>
      {SECTIONS.map(({ level, title }) => (
        <section key={level} className="flex flex-col gap-2">
          <h2 className="text-base font-semibold">{title}</h2>
          <RoleList
            workspaceId={id}
            level={level}
            title={title}
            roles={ordered(items)}
            grantable={grantable}
          />
        </section>
      ))}
    </AppPage>
  );
}
