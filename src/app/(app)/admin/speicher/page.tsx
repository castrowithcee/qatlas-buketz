import type { Metadata } from "next";
import { headers } from "next/headers";
import { notFound } from "next/navigation";
import { AppPage } from "@/app/_ui/app-page";
import { getTimeZone } from "@/lib/accounts/time-zone";
import { accountActor } from "@/lib/auth/actor";
import { requireInstanceAdmin } from "@/lib/auth/page";
import { getInstanceOverview } from "@/lib/instance-overview";
import { listAllWorkspaces, listStorageLimits } from "@/lib/workspaces";
import { StorageView } from "./storage-view";

export const metadata: Metadata = { title: "Speicher – Qatlas One" };

export default async function InstanceStoragePage() {
  const session = await requireInstanceAdmin();
  const actor = accountActor(session.user.id);
  const request = await headers();
  const [result, list, limits] = await Promise.all([
    getInstanceOverview(actor),
    listAllWorkspaces(request),
    listStorageLimits(request),
  ]);
  if (
    result.status !== "ok" ||
    list.status !== "ok" ||
    limits.status !== "ok"
  ) {
    notFound();
  }
  return (
    <AppPage title="Speicher">
      <StorageView
        storage={result.overview.storage}
        deleted={
          new Set(
            list.workspaces
              .filter(({ deletion }) => deletion)
              .map(({ id }) => id),
          )
        }
        limits={limits.limits}
        timeZone={await getTimeZone(actor)}
      />
    </AppPage>
  );
}
