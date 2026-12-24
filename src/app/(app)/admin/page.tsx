import type { Metadata } from "next";
import { headers } from "next/headers";
import Link from "next/link";
import { requireInstanceAdmin } from "@/lib/auth/page";
import { listOpenInvitations } from "@/lib/invitations";
import { listAllWorkspaces } from "@/lib/workspaces";
import {
  ADMIN_ACCOUNTS_PATH,
  ADMIN_LOG_PATH,
  ADMIN_SETTINGS_PATH,
  ADMIN_SCAN_PATH,
} from "@/lib/auth/routes";
import { AppPage } from "@/app/_ui/app-page";
import { buttonClass } from "@/app/_ui/button";
import { Named } from "@/app/_ui/symbol";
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
    <AppPage title="Administration">
      <p className="text-muted text-sm">Angemeldet als {session.user.email}</p>

      <nav aria-label="Kontoverwaltung" className="flex flex-wrap gap-2">
        <Link href={ADMIN_ACCOUNTS_PATH} className={buttonClass()}>
          Konten
        </Link>
        <Link href={ADMIN_LOG_PATH} className={buttonClass()}>
          Protokoll
        </Link>
        <Link href={ADMIN_SETTINGS_PATH} className={buttonClass()}>
          Einstellungen
        </Link>
        <Link href={ADMIN_SCAN_PATH} className={buttonClass()}>
          Virenscan
        </Link>
      </nav>

      <section className="flex flex-col gap-4">
        <h2 className="text-base font-semibold">Workspace anlegen</h2>
        <WorkspaceForm />
      </section>

      <section className="flex flex-col gap-2">
        <h2 className="text-base font-semibold">Workspaces</h2>
        {workspaces.length === 0 ? (
          <p className="text-muted text-sm">Keine.</p>
        ) : (
          <ul className="divide-line border-line rounded-box divide-y border">
            {workspaces.map((workspace) => (
              <li key={workspace.id} className="flex flex-col p-3 text-sm">
                <span className="font-medium">
                  <Named
                    kind="workspace"
                    id={workspace.id}
                    name={workspace.name}
                  />
                </span>
                <span className="text-muted break-all">
                  Owner:{" "}
                  {workspace.owners.map((owner) => owner.email).join(", ")}
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="flex flex-col gap-4">
        <h2 className="text-base font-semibold">Konto einladen</h2>
        <InviteForm />
      </section>

      <section className="flex flex-col gap-2">
        <h2 className="text-base font-semibold">Offene Einladungen</h2>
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
    </AppPage>
  );
}
