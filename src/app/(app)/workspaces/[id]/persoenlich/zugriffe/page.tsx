import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { AppPage } from "@/app/_ui/app-page";
import { RulesText } from "@/app/_ui/inspection/area-rules";
import { loadAreaRules } from "@/app/_ui/inspection/area-rules-data";
import {
  InspectionLog,
  LOG_ENTRIES_PER_PAGE,
  readBefore,
  type LogQuery,
} from "@/app/_ui/inspection/log";
import { getTimeZone } from "@/lib/accounts/time-zone";
import { requireSession } from "@/lib/auth/page";
import { ownInspectionsPath, workspacePersonalPath } from "@/lib/auth/routes";
import { listInspectionLog } from "@/lib/inspection";
import { currentActor } from "../../../../own-workspaces";

export const metadata: Metadata = {
  title: "Zugriffe auf deinen Bereich – Qatlas One",
};

/** Not below the area: who looked into it stays to be seen once it is gone. */
export default async function OwnInspectionsPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: LogQuery;
}) {
  const { id } = await params;
  await requireSession();
  const actor = await currentActor();
  const rules = actor && (await loadAreaRules(actor, id, null));
  if (!rules) notFound();
  const before = await readBefore(searchParams);
  const [page, timeZone] = await Promise.all([
    listInspectionLog(actor, id, {
      mine: true,
      limit: LOG_ENTRIES_PER_PAGE,
      after: before,
    }),
    getTimeZone(actor),
  ]);
  if (!page) notFound();
  const home = workspacePersonalPath(id);

  return (
    <AppPage
      title="Zugriffe auf deinen Bereich"
      crumb={{ href: home, label: "Persönlicher Bereich" }}
      back={{ href: home, label: "Zurück zum persönlichen Bereich" }}
    >
      <section className="flex flex-col gap-3">
        <h2 className="text-base font-semibold">Was gilt hier?</h2>
        <RulesText {...rules} />
      </section>
      <section className="flex flex-col gap-3">
        <h2 className="text-base font-semibold">Protokoll</h2>
        <InspectionLog
          page={page}
          before={before}
          path={ownInspectionsPath(id)}
          mine
          timeZone={timeZone}
        />
      </section>
    </AppPage>
  );
}
