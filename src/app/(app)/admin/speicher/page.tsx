import type { Metadata } from "next";
import { headers } from "next/headers";
import { notFound } from "next/navigation";
import { AppPage } from "@/app/_ui/app-page";
import { getTimeZone } from "@/lib/accounts/time-zone";
import { accountActor } from "@/lib/auth/actor";
import { requireInstanceAdmin } from "@/lib/auth/page";
import { getInstanceOverview } from "@/lib/instance-overview";
import { listAllWorkspaces } from "@/lib/workspaces";
import { StorageView } from "./storage-view";

export const metadata: Metadata = { title: "Speicher – Buketz" };

export default async function InstanceStoragePage() {
  const session = await requireInstanceAdmin();
  const actor = accountActor(session.user.id);
  const [result, list] = await Promise.all([
    getInstanceOverview(actor),
    listAllWorkspaces(await headers()),
  ]);
  if (result.status !== "ok" || list.status !== "ok") notFound();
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
        timeZone={await getTimeZone(actor)}
      />
    </AppPage>
  );
}
