import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";
import { AppPage } from "@/app/_ui/app-page";
import { loadMembersToInspect } from "@/app/_ui/inspection/data";
import {
  InspectionLog,
  LOG_ENTRIES_PER_PAGE,
  readBefore,
  type LogQuery,
} from "@/app/_ui/inspection/log";
import { getTimeZone } from "@/lib/accounts/time-zone";
import { requireSession } from "@/lib/auth/page";
import {
  personalAreasLogPath,
  personalAreasPath,
  TOTP_SETUP_PATH,
} from "@/lib/auth/routes";
import {
  getInspectionSettings,
  inspectionDenied,
  listInspectionLog,
} from "@/lib/inspection";
import { keptText } from "@/lib/inspection/text";
import { currentActor } from "../../../../own-workspaces";

export const metadata: Metadata = { title: "Protokoll – Buketz" };

export default async function PersonalAreasLogPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: LogQuery;
}) {
  const { id } = await params;
  await requireSession();
  const actor = await currentActor();
  const denied = actor && (await inspectionDenied(actor, id));
  if (denied === "totp_required") redirect(TOTP_SETUP_PATH);
  if (!actor || denied) notFound();
  const before = await readBefore(searchParams);
  const [page, settings, timeZone] = await Promise.all([
    listInspectionLog(actor, id, {
      limit: LOG_ENTRIES_PER_PAGE,
      after: before,
    }),
    getInspectionSettings(actor, id),
    getTimeZone(actor),
  ]);
  if (!page || !settings) notFound();

  const { former } = await loadMembersToInspect(actor, id, timeZone);

  return (
    <AppPage
      title="Protokoll"
      crumb={{ href: personalAreasPath(id), label: "Persönliche Bereiche" }}
      back={{
        href: personalAreasPath(id),
        label: "Zurück zu den persönlichen Bereichen",
      }}
    >
      <p className="text-muted text-sm">
        {`Wird ${keptText(settings.rules.keep_months)} aufbewahrt.`}
      </p>
      <InspectionLog
        page={page}
        before={before}
        path={personalAreasLogPath(id)}
        mine={false}
        former={former}
        timeZone={timeZone}
      />
    </AppPage>
  );
}
