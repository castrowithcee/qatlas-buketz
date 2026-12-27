import type { Metadata } from "next";
import { requireInstanceAdmin } from "@/lib/auth/page";
import { readInstanceSetting } from "@/lib/instance-settings";
import { AppPage } from "@/app/_ui/app-page";
import { TrashDaysForm } from "@/app/_ui/trash-days-form";
import { MAX_TRASH_DAYS, YEAR_TRASH_DAYS } from "@/lib/workspaces/trash-days";
import { changeTrashLimitAction } from "./actions";
import { apiLimitTexts } from "./api-limits";
import { ApiLimitsForm } from "./api-limits-form";
import { ExternalBackupForm } from "./external-backup-form";
import { LinkPreviewsForm } from "./link-previews-form";
import { NetworksForm } from "./networks-form";
import { ReleaseCheckForm } from "./release-check-form";
import { StreamLimitsForm } from "./stream-limits-form";

export const metadata: Metadata = { title: "Einstellungen – Buketz" };

export default async function InstanceSettingsPage() {
  await requireInstanceAdmin();
  const allowed = await readInstanceSetting("webhooks.allowed_networks");
  const trash = await readInstanceSetting("trash.max_days");
  const previews = await readInstanceSetting("link_previews.enabled");
  const releases = await readInstanceSetting("release_check.enabled");
  const streams = await readInstanceSetting("sync.stream_limits");
  const limits = await readInstanceSetting("api.limits");
  const backup = await readInstanceSetting("backup.external");
  return (
    <AppPage title="Einstellungen">
      <section className="flex flex-col gap-3">
        <h2 className="text-base font-semibold">Papierkorb</h2>
        <p className="text-muted text-sm">
          So lange darf ein Workspace Gelöschtes höchstens aufbewahren. Wählt
          ein Workspace länger, gilt für ihn diese Obergrenze.
        </p>
        <TrashDaysForm
          action={changeTrashLimitAction}
          label="Obergrenze der Aufbewahrung"
          presets={[YEAR_TRASH_DAYS, 2 * YEAR_TRASH_DAYS]}
          days={trash.value}
          version={trash.version ?? ""}
          max={MAX_TRASH_DAYS}
          unlimited
          warnAbove={YEAR_TRASH_DAYS}
        />
      </section>
      <section className="flex flex-col gap-3">
        <h2 className="text-base font-semibold">Webhooks</h2>
        <NetworksForm
          networks={allowed.value.join("\n")}
          version={allowed.version}
        />
      </section>
      <section className="flex flex-col gap-3">
        <h2 className="text-base font-semibold">Sicherung</h2>
        <ExternalBackupForm external={backup.value} version={backup.version} />
      </section>
      <section className="flex flex-col gap-3">
        <h2 className="text-base font-semibold">Neue Versionen</h2>
        <ReleaseCheckForm enabled={releases.value} version={releases.version} />
      </section>
      <section className="flex flex-col gap-3">
        <h2 className="text-base font-semibold">Link-Vorschau</h2>
        <LinkPreviewsForm enabled={previews.value} version={previews.version} />
      </section>
      <section className="flex flex-col gap-3">
        <h2 className="text-base font-semibold">Laufende Aktualisierung</h2>
        <StreamLimitsForm
          account={String(streams.value.account)}
          token={String(streams.value.token)}
          version={streams.version}
        />
      </section>
      <section className="flex flex-col gap-3">
        <h2 className="text-base font-semibold">Grenzen für Anfragen</h2>
        <ApiLimitsForm
          values={apiLimitTexts((name) => limits.value[name])}
          version={limits.version}
        />
      </section>
    </AppPage>
  );
}
