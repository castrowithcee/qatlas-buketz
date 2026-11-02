import type { Metadata } from "next";
import { headers } from "next/headers";
import Link from "next/link";
import { requireInstanceAdmin } from "@/lib/auth/page";
import { listOpenInvitations } from "@/lib/invitations";
import { Shell } from "../_ui/form";
import { SignOutButton } from "../_ui/sign-out-button";
import { InviteForm } from "./invite-form";

export const metadata: Metadata = { title: "Administration – Buketz" };

const date = new Intl.DateTimeFormat("de-DE", {
  dateStyle: "medium",
  timeStyle: "short",
});

export default async function AdminPage() {
  const session = await requireInstanceAdmin();
  const invitations = await listOpenInvitations(await headers());
  return (
    <Shell title="Administration">
      <p className="text-muted text-sm">Angemeldet als {session.user.email}</p>

      <section className="flex flex-col gap-4">
        <h2 className="text-lg font-semibold">Konto einladen</h2>
        <InviteForm />
      </section>

      <section className="flex flex-col gap-2">
        <h2 className="text-lg font-semibold">Offene Einladungen</h2>
        {invitations.length === 0 ? (
          <p className="text-muted text-sm">Keine.</p>
        ) : (
          <ul className="divide-line border-line divide-y rounded-md border">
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
        <Link href="/" className="border-line rounded-md border px-4 py-2.5">
          Start
        </Link>
        <SignOutButton />
      </div>
    </Shell>
  );
}
