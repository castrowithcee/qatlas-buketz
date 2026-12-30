import type { Metadata } from "next";
import Link from "next/link";
import { SIGN_IN_PATH } from "@/lib/auth/routes";
import { verifyInvitation } from "@/lib/invitations";
import { Notice, Shell } from "../../_ui/form";
import { AcceptForm } from "./accept-form";

export const metadata: Metadata = {
  title: "Einladung – Qatlas One",
  // The URL carries the one-time token.
  referrer: "no-referrer",
};

export default async function InvitationPage({
  params,
}: {
  params: Promise<{ token: string }>;
}) {
  const { token } = await params;
  const invitation = await verifyInvitation(token);
  return (
    <Shell title="Einladung">
      {invitation ? (
        <AcceptForm token={token} email={invitation.email} />
      ) : (
        <>
          <Notice tone="error">
            Dieser Einladungslink ist ungültig, abgelaufen oder schon benutzt.
            Bitte um eine neue Einladung.
          </Notice>
          <Link href={SIGN_IN_PATH} className="text-sm underline">
            Zur Anmeldung
          </Link>
        </>
      )}
    </Shell>
  );
}
