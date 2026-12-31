import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { AppPage } from "@/app/_ui/app-page";
import { getTimeZone } from "@/lib/accounts/time-zone";
import { accountActor } from "@/lib/auth/actor";
import { requireInstanceAdmin } from "@/lib/auth/page";
import { getInstanceOverview } from "@/lib/instance-overview";
import { readStartLists } from "./data";
import { OverviewView } from "./overview-view";

export const metadata: Metadata = { title: "Übersicht – Qatlas One" };

export default async function InstanceOverviewPage() {
  const session = await requireInstanceAdmin();
  const actor = accountActor(session.user.id);
  const [result, lists] = await Promise.all([
    getInstanceOverview(actor),
    readStartLists(),
  ]);
  if (result.status !== "ok") notFound();
  return (
    <AppPage title="Übersicht">
      <OverviewView
        overview={result.overview}
        lists={lists}
        now={new Date().toISOString()}
        timeZone={await getTimeZone(actor)}
      />
    </AppPage>
  );
}
