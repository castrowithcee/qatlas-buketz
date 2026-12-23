import type { Metadata } from "next";
import Link from "next/link";
import { AppPage } from "@/app/_ui/app-page";
import { workspaceGroupsPath } from "@/lib/auth/routes";
import { CreateGroupForm } from "./group-forms";
import { memberCount, requireGroups } from "./load";

export const metadata: Metadata = { title: "Gruppen – Buketz" };

export default async function GroupsPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  const { page, canManage } = await requireGroups(id);

  return (
    <AppPage title={`Gruppen: ${page.workspaceName}`}>
      <section className="flex flex-col gap-2">
        <h2 className="text-base font-semibold">Gruppen</h2>
        <p className="text-muted text-sm">
          Eine Gruppe bekommt an einem Projekt oder Teamspace eine Rolle, und
          ihre Mitglieder haben sie, solange sie dazugehören.
        </p>
        {page.items.length === 0 ? (
          <p className="text-muted text-sm">Keine.</p>
        ) : (
          <ul className="divide-line border-line rounded-box divide-y border">
            {page.items.map((group) => (
              <li key={group.id}>
                <Link
                  href={`${workspaceGroupsPath(id)}/${group.id}`}
                  className="hover:bg-active flex flex-col gap-1 p-3 text-sm"
                >
                  <span className="font-semibold wrap-anywhere">
                    {group.name}
                  </span>
                  {group.description && (
                    <span className="wrap-anywhere">{group.description}</span>
                  )}
                  <span className="text-muted">
                    {memberCount(group.memberCount)}
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        )}
      </section>
      {canManage && (
        <section className="flex flex-col gap-4">
          <h2 className="text-base font-semibold">Gruppe anlegen</h2>
          <CreateGroupForm workspaceId={id} />
        </section>
      )}
    </AppPage>
  );
}
