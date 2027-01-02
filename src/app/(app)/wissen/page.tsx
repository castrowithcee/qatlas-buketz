import type { Metadata } from "next";
import { headers } from "next/headers";
import Link from "next/link";
import { redirect } from "next/navigation";
import { requireSession } from "@/lib/auth/page";
import { workspaceTeamspacesPath } from "@/lib/auth/routes";
import { listOwnWorkspaces } from "@/lib/workspaces";
import { AppPage } from "@/app/_ui/app-page";
import { Sign } from "@/app/_ui/symbol";

export const metadata: Metadata = { title: "Wissen – Qatlas One" };

export default async function KnowledgePage() {
  await requireSession();
  const workspaces = await listOwnWorkspaces(await headers());
  if (workspaces.length === 1) {
    redirect(workspaceTeamspacesPath(workspaces[0]!.id));
  }
  return (
    <AppPage title="Wissen">
      {workspaces.length === 0 ? (
        <p className="text-muted text-sm">
          Du bist noch in keinem Workspace. Ein Admin eines Workspace kann dich
          hinzufügen.
        </p>
      ) : (
        <ul className="divide-line border-line rounded-box divide-y border">
          {workspaces.map((workspace) => (
            <li key={workspace.id}>
              <Link
                prefetch={false}
                href={workspaceTeamspacesPath(workspace.id)}
                className="hover:bg-active flex items-center gap-2 p-3"
              >
                <Sign kind="workspace" id={workspace.id} />
                <span className="min-w-0 wrap-anywhere">
                  Teamspaces in {workspace.name}
                </span>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </AppPage>
  );
}
