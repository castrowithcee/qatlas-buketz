import type { Metadata } from "next";
import { headers } from "next/headers";
import { notFound, redirect } from "next/navigation";
import { getSessionActor } from "@/lib/auth/access";
import { requireSession } from "@/lib/auth/page";
import { TOTP_SETUP_PATH } from "@/lib/auth/routes";
import { getWorkspaceTrash } from "@/lib/workspaces/trash";
import { MAX_TRASH_DAYS } from "@/lib/workspaces/trash-days";
import { AppPage } from "@/app/_ui/app-page";
import { daysLabel } from "@/app/_ui/trash-days";
import { TrashDaysForm } from "@/app/_ui/trash-days-form";
import { changeWorkspaceTrashAction } from "./actions";

export const metadata: Metadata = { title: "Einstellungen – Buketz" };

const PRESETS = [30, 90, 180, 365];

export default async function WorkspaceSettingsPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  await requireSession();
  const actor = await getSessionActor(await headers());
  const trash = actor && (await getWorkspaceTrash(actor, id));
  if (trash?.status === "totp_required") redirect(TOTP_SETUP_PATH);
  if (trash?.status !== "ok") notFound();
  const { days, effectiveDays, maxDays, version } = trash;
  const max = maxDays === "unlimited" ? MAX_TRASH_DAYS : maxDays;

  return (
    <AppPage title={`Einstellungen: ${trash.workspaceName}`}>
      <section className="flex flex-col gap-3">
        <h2 className="text-base font-semibold">Papierkorb</h2>
        <p className="text-muted text-sm">
          So lange lassen sich gelöschte Aufgaben und Seiten wiederherstellen.
          Gerechnet wird ab dem Löschen, auch für das, was schon im Papierkorb
          liegt. Obergrenze der Instanz: {daysLabel(maxDays)}.
        </p>
        {days !== effectiveDays && (
          <p className="text-sm">
            Gewählt ist {daysLabel(days)}. Die Instanz erlaubt weniger, deshalb
            gilt die Obergrenze.
          </p>
        )}
        <TrashDaysForm
          action={changeWorkspaceTrashAction.bind(null, id)}
          label="Aufbewahrung"
          presets={PRESETS.filter((preset) => preset <= max)}
          days={effectiveDays}
          version={String(version)}
          max={max}
          unlimited={maxDays === "unlimited"}
        />
      </section>
    </AppPage>
  );
}
