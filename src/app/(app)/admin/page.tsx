import type { Metadata } from "next";
import { headers } from "next/headers";
import Link from "next/link";
import { requireInstanceAdmin } from "@/lib/auth/page";
import { listOpenInvitations } from "@/lib/invitations";
import { listAllWorkspaces } from "@/lib/workspaces";
import { buttonClass } from "@/app/_ui/button";
import { Shell } from "@/app/_ui/form";
import { SignOutButton } from "@/app/_ui/sign-out-button";
import { InviteForm } from "./invite-form";
import { WorkspaceForm } from "./workspace-form";

export const metadata: Metadata = { title: "Administration – Buketz" };

const date = new Intl.DateTimeFormat("de-DE", {
  dateStyle: "medium",
  timeStyle: "short",
});

export default async function AdminPage() {
  const session = await requireInstanceAdmin();
  const invitations = await listOpenInvitations(await headers());
  const overview = await listAllWorkspaces(await headers());
  const workspaces = overview.status === "ok" ? overview.workspaces : [];
  return (
    <Shell title="Administration">
      <p className="text-muted text-sm">Angemeldet als {session.user.email}</p>

      <section className="flex flex-col gap-4">
        <h2 className="text-lg font-semibold">Workspace anlegen</h2>
        <WorkspaceForm />
      </section>

      <section className="flex flex-col gap-2">
        <h2 className="text-lg font-semibold">Workspaces</h2>
        {workspaces.length === 0 ? (
          <p className="text-muted text-sm">Keine.</p>
        ) : (
          <ul className="divide-line border-line rounded-box divide-y border">
            {workspaces.map((workspace) => (
              <li key={workspace.id} className="flex flex-col p-3 text-sm">
                <span className="font-medium break-all">{workspace.name}</span>
                <span className="text-muted break-all">
                  Admin: {workspace.admins.map((a) => a.email).join(", ")}
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="flex flex-col gap-4">
        <h2 className="text-lg font-semibold">Konto einladen</h2>
        <InviteForm />
      </section>

      <section className="flex flex-col gap-2">
        <h2 className="text-lg font-semibold">Offene Einladungen</h2>
        {invitations.length === 0 ? (
          <p className="text-muted text-sm">Keine.</p>
        ) : (
          <ul className="divide-line border-line rounded-box divide-y border">
            {invitations.map((invitation) => (
              <li key={invitation.id} className="flex flex-col p-3 text-sm">
                <span className="break-all">
                  {invitation.name
                    ? `${invitation.name} <${invitation.email}>`
                    : invitation.email}
                </span>
                <span className="text-muted">
                  {invitation.expired
                    ? "abgelaufen"
                    : `gültig bis ${date.format(invitation.expiresAt)}`}
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>

      <div className="flex gap-3">
        <Link href="/" className={buttonClass()}>
          Start
        </Link>
        <SignOutButton />
      </div>
    </Shell>
  );
}
