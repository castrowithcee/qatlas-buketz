import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";
import { AppPage } from "@/app/_ui/app-page";
import { getTimeZone } from "@/lib/accounts/time-zone";
import { requireSession } from "@/lib/auth/page";
import { TOTP_SETUP_PATH } from "@/lib/auth/routes";
import { getExternalAccess } from "@/lib/workspaces/external-access";
import { getWorkspaceUsage } from "@/lib/workspaces/usage";
import { currentActor } from "../../../../own-workspaces";
import { UsageView } from "./usage-view";

export const metadata: Metadata = { title: "Übersicht – Buketz" };

export default async function WorkspaceUsagePage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  await requireSession();
  const actor = await currentActor();
  const result = actor && (await getWorkspaceUsage(actor, id));
  if (result?.status === "totp_required") redirect(TOTP_SETUP_PATH);
  if (!actor || result?.status !== "ok") notFound();
  const external = await getExternalAccess(actor, id);
  if (external.status !== "ok") notFound();

  return (
    <AppPage title={`Übersicht: ${result.workspaceName}`}>
      <UsageView
        workspaceId={id}
        usage={result.usage}
        external={external.access}
        timeZone={await getTimeZone(actor)}
      />
    </AppPage>
  );
}
