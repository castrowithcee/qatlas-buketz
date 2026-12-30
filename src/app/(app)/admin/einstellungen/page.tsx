import type { Metadata } from "next";
import type { ReactNode } from "react";
import { requireInstanceAdmin } from "@/lib/auth/page";
import { readInstanceSetting } from "@/lib/instance-settings";
import { AppPage } from "@/app/_ui/app-page";
import { SettingsList } from "@/app/_ui/settings-list";
import { daysLabel } from "@/app/_ui/trash-days";
import { TrashDaysForm } from "@/app/_ui/trash-days-form";
import { MAX_TRASH_DAYS, YEAR_TRASH_DAYS } from "@/lib/workspaces/trash-days";
import {
  changeExternalBackupAction,
  changeLinkPreviewsAction,
  changeReleaseCheckAction,
  changeTrashLimitAction,
} from "./actions";
import { apiLimitTexts } from "./api-limits";
import { ApiLimitsForm } from "./api-limits-form";
import { NetworksForm } from "./networks-form";
import { SwitchRow, WindowRow } from "./rows";
import { StreamLimitsForm } from "./stream-limits-form";

export const metadata: Metadata = { title: "Einstellungen – Qatlas One" };

const TRASH_HINT =
  "So lange darf ein Workspace Gelöschtes höchstens aufbewahren. Wählt ein Workspace länger, gilt für ihn diese Obergrenze.";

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
      <Group title="Aufbewahrung und Sicherung">
        <WindowRow
          title="Papierkorb höchstens"
          hint={`${daysLabel(trash.value)}. ${TRASH_HINT}`}
        >
          <p className="text-muted text-sm">{TRASH_HINT}</p>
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
        </WindowRow>
        <SwitchRow
          title="Sicherung außerhalb von Qatlas One"
          name="external"
          on={backup.value}
          version={backup.version}
          change={changeExternalBackupAction}
          hint="Sicherst du den Server auf anderem Weg als mit dem Dienst von Qatlas One, kennzeichne das hier. Die Übersicht nennt die Sicherung dann extern und warnt nicht."
        />
      </Group>
      <Group title="Verbindungen nach außen">
        <SwitchRow
          title="Nach neuen Versionen suchen"
          name="enabled"
          on={releases.value}
          version={releases.version}
          change={changeReleaseCheckAction}
          hint="Qatlas One fragt dafür einmal am Tag bei GitHub nach. Übertragen wird nur diese Anfrage, GitHub sieht dabei die Internetadresse des Servers. Abgeschaltet fragt Qatlas One nicht nach und zeigt keinen Hinweis."
        />
        <SwitchRow
          title="Vorschauen externer Links abrufen"
          name="enabled"
          on={previews.value}
          version={previews.version}
          change={changeLinkPreviewsAction}
          hint="Für eine Vorschau ruft Qatlas One eine eingefügte Adresse ab. Der fremde Server erfährt dadurch diese Adresse. Abgeschaltet ruft Qatlas One nichts ab, vorhandene Vorschauen bleiben sichtbar."
        />
        <WindowRow
          title="Webhooks in private Netze"
          hint={allowed.value.join(", ") || "Keine erlaubt"}
        >
          <NetworksForm
            networks={allowed.value.join("\n")}
            version={allowed.version}
          />
        </WindowRow>
      </Group>
      <Group
        title="Grenzen"
        hint="Damit ein Agent die anderen nicht ausbremst."
      >
        <WindowRow
          title="Anfragen"
          window="Grenzen für Anfragen"
          hint={`${limits.value.requests} je Minute und Token`}
        >
          <ApiLimitsForm
            values={apiLimitTexts((name) => limits.value[name])}
            version={limits.version}
          />
        </WindowRow>
        <WindowRow
          title="Laufende Aktualisierung"
          hint={`${streams.value.account} Verbindungen je Konto`}
        >
          <StreamLimitsForm
            account={String(streams.value.account)}
            token={String(streams.value.token)}
            version={streams.version}
          />
        </WindowRow>
      </Group>
    </AppPage>
  );
}

function Group({
  title,
  hint,
  children,
}: {
  title: string;
  hint?: string;
  children: ReactNode;
}) {
  return (
    <section className="flex flex-col gap-2">
      <h2 className="text-base font-semibold">{title}</h2>
      {hint && <p className="text-muted text-sm">{hint}</p>}
      <SettingsList label={title}>{children}</SettingsList>
    </section>
  );
}
