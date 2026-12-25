import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { AppPage } from "@/app/_ui/app-page";
import { getTimeZone } from "@/lib/accounts/time-zone";
import { accountActor } from "@/lib/auth/actor";
import { requireInstanceAdmin } from "@/lib/auth/page";
import { getInstanceOverview } from "@/lib/instance-overview";
import { OverviewView } from "./overview-view";

export const metadata: Metadata = { title: "Übersicht – Buketz" };

export default async function InstanceOverviewPage() {
  const session = await requireInstanceAdmin();
  const actor = accountActor(session.user.id);
  const result = await getInstanceOverview(actor);
  if (result.status !== "ok") notFound();
  return (
    <AppPage title="Übersicht">
      <OverviewView
        overview={result.overview}
        timeZone={await getTimeZone(actor)}
      />
    </AppPage>
  );
}
