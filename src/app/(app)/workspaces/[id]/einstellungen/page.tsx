import type { Metadata } from "next";
import { headers } from "next/headers";
import { notFound, redirect } from "next/navigation";
import { getSessionActor } from "@/lib/auth/access";
import { requireSession } from "@/lib/auth/page";
import { TOTP_SETUP_PATH } from "@/lib/auth/routes";
import { getChatRetention } from "@/lib/chat";
import { getCalendarTitles } from "@/lib/workspaces/calendar-titles";
import { getWorkspaceHistory } from "@/lib/workspaces/history-days";
import { getWorkspaceName } from "@/lib/workspaces/rename";
import { getWorkspaceTrash } from "@/lib/workspaces/trash";
import { MAX_TRASH_DAYS } from "@/lib/workspaces/trash-days";
import { AppPage } from "@/app/_ui/app-page";
import { SettingsList, SettingsRow } from "@/app/_ui/settings-list";
import { SymbolSetting } from "@/app/_ui/symbol-button";
import { daysLabel } from "@/app/_ui/trash-days";
import { TrashDaysForm } from "@/app/_ui/trash-days-form";
import {
  changeWorkspaceHistoryAction,
  changeWorkspaceTrashAction,
  renameWorkspaceAction,
} from "./actions";
import { CalendarTitlesSetting } from "./calendar-titles";
import { ChatRetentionSetting } from "./chat-retention";
import { DeleteWorkspaceSetting } from "./delete-workspace";
import { RenameForm } from "./rename-form";

export const metadata: Metadata = { title: "Allgemein – Qatlas One" };

const PRESETS = [30, 90, 180, 365];
const HISTORY_PRESETS = [30, 90, 365, 730];
// The whole line on a phone, a column beside the text else.
const RETENTION = "w-full sm:w-72";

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
  if (!actor || trash?.status !== "ok") notFound();
  // Only an owner may rename, everybody else gets the page without the form.
  const identity = await getWorkspaceName(actor, id);
  const { days, effectiveDays, maxDays, version } = trash;
  const history = await getWorkspaceHistory(actor, id);
  const calendar = await getCalendarTitles(actor, id);
  const messages =
    identity.status === "ok" ? await getChatRetention(actor, id) : null;
  const max = maxDays === "unlimited" ? MAX_TRASH_DAYS : maxDays;

  return (
    <AppPage title="Allgemein">
      {identity.status === "ok" && (
        <section className="flex flex-col gap-3">
          <h2 className="text-base font-semibold">Name</h2>
          <RenameForm
            action={renameWorkspaceAction.bind(null, id)}
            name={identity.name}
            version={identity.version}
          />
        </section>
      )}
      {identity.status === "ok" && (
        <section className="flex flex-col gap-3">
          <h2 className="text-base font-semibold">Symbol</h2>
          <SymbolSetting kind="workspace" id={id} name={identity.name} />
        </section>
      )}
      <section className="flex flex-col gap-3">
        <h2 className="text-base font-semibold">Aufbewahrung</h2>
        <SettingsList label="Aufbewahrung">
          <SettingsRow
            title="Papierkorb"
            actionClass={RETENTION}
            action={
              <TrashDaysForm
                inline
                action={changeWorkspaceTrashAction.bind(null, id)}
                label="Aufbewahrung"
                presets={PRESETS.filter((preset) => preset <= max)}
                days={effectiveDays}
                version={String(version)}
                max={max}
                unlimited={maxDays === "unlimited"}
              />
            }
          >
            <p>
              So lange lassen sich gelöschte Aufgaben, Seiten, Boards und
              Dateien wiederherstellen. Gerechnet wird ab dem Löschen, auch für
              das, was schon im Papierkorb liegt. Obergrenze der Instanz:{" "}
              {daysLabel(maxDays)}.
            </p>
            {days !== effectiveDays && (
              <p className="text-fg">
                Gewählt ist {daysLabel(days)}. Die Instanz erlaubt weniger,
                deshalb gilt die Obergrenze.
              </p>
            )}
          </SettingsRow>
          {history.status === "ok" && (
            <SettingsRow
              title="Verlauf der Bases"
              actionClass={RETENTION}
              action={
                <TrashDaysForm
                  inline
                  action={changeWorkspaceHistoryAction.bind(null, id)}
                  label="Aufbewahrung des Verlaufs"
                  presets={HISTORY_PRESETS}
                  days={history.days}
                  version={String(history.version)}
                  max={MAX_TRASH_DAYS}
                  unlimited
                />
              }
            >
              <p>
                So lange bleibt nachlesbar, wer in den Bases was geändert hat.
                Älteres wird täglich gelöscht.
              </p>
            </SettingsRow>
          )}
          {messages && (
            <ChatRetentionSetting
              workspaceId={id}
              retention={messages}
              actionClass={RETENTION}
            />
          )}
        </SettingsList>
      </section>
      {calendar.status === "ok" && (
        <section className="flex flex-col gap-3">
          <h2 className="text-base font-semibold">Kalender</h2>
          <SettingsList label="Kalender">
            <CalendarTitlesSetting
              workspaceId={id}
              shown={calendar.shown}
              version={calendar.version}
            />
          </SettingsList>
        </section>
      )}
      {identity.status === "ok" && (
        <section className="flex flex-col gap-3">
          <h2 className="text-base font-semibold">Workspace löschen</h2>
          <DeleteWorkspaceSetting id={id} name={identity.name} />
        </section>
      )}
    </AppPage>
  );
}
