import type { Metadata } from "next";
import { headers } from "next/headers";
import { notFound, redirect } from "next/navigation";
import { AppPage } from "@/app/_ui/app-page";
import { getSessionActor } from "@/lib/auth/access";
import { requireSession } from "@/lib/auth/page";
import { TOTP_SETUP_PATH } from "@/lib/auth/routes";
import {
  getGuestSettings,
  getPublicAppSettings,
  getPublicSettings,
} from "@/lib/shares";
import { GuestLinks } from "./guest-links";
import { PublicApps } from "./public-apps";
import { PublicShares } from "./public-shares";

export const metadata: Metadata = {
  title: "Öffentliche Freigaben – Qatlas One",
};

export default async function PublicSharesPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  await requireSession();
  const actor = await getSessionActor(await headers());
  const settings = actor && (await getPublicSettings(actor, id));
  if (settings?.status === "totp_required") redirect(TOTP_SETUP_PATH);
  // Only for owners.
  if (settings?.status !== "ok") notFound();
  const apps = await getPublicAppSettings(actor!, id);
  const guests = await getGuestSettings(actor!, id);
  if (apps.status !== "ok" || guests.status !== "ok") notFound();
  return (
    <AppPage title="Öffentliche Freigaben">
      <div className="flex flex-col gap-8">
        <PublicShares
          workspaceId={id}
          allowed={settings.allowed}
          version={settings.version}
          shares={settings.shares}
        />
        <PublicApps
          workspaceId={id}
          allowed={apps.allowed}
          version={apps.version}
          apps={apps.apps}
        />
        <GuestLinks
          workspaceId={id}
          allowed={guests.allowed}
          version={guests.version}
          links={guests.links}
        />
      </div>
    </AppPage>
  );
}
