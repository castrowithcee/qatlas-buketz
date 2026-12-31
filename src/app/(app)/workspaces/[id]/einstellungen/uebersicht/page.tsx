import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";
import { AppPage } from "@/app/_ui/app-page";
import { getTimeZone } from "@/lib/accounts/time-zone";
import { listAuditLines } from "@/lib/audit";
import { requireSession } from "@/lib/auth/page";
import { TOTP_SETUP_PATH } from "@/lib/auth/routes";
import { getExternalAccess } from "@/lib/workspaces/external-access";
import { getWorkspaceUsage } from "@/lib/workspaces/usage";
import { currentActor } from "../../../../own-workspaces";
import { readAlertHints } from "../../protokoll/alert-data";
import { AlertHints } from "../../protokoll/alert-hints";
import { RECENT_LINES, RecentSection } from "./recent-section";
import { UsageView } from "./usage-view";

export const metadata: Metadata = { title: "Übersicht – Qatlas One" };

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

  // Refused without audit.view: then there is no section.
  const recent = await listAuditLines(actor, id, {
    limit: RECENT_LINES,
    after: null,
  });
  const timeZone = await getTimeZone(actor);
  const now = new Date().toISOString();
  // Only for an owner.
  const hints = await readAlertHints(actor, id, now, timeZone);

  return (
    <AppPage title="Übersicht">
      {/* Room for the two columns, which the narrow page has not. */}
      <div data-wide className="flex w-full max-w-[67.5rem] flex-col gap-6">
        {hints && <AlertHints workspaceId={id} {...hints} />}
        <UsageView
          workspaceId={id}
          usage={result.usage}
          external={external.access}
          timeZone={timeZone}
          recent={
            recent.status === "ok" && (
              <RecentSection
                workspaceId={id}
                lines={recent.items}
                now={now}
                timeZone={timeZone}
              />
            )
          }
        />
      </div>
    </AppPage>
  );
}
