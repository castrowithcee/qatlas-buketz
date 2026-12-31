import type { ChatRetention } from "@/lib/chat";
import {
  CHAT_RETENTION_MAX_DAYS,
  CHAT_RETENTION_MIN_DAYS,
} from "@/lib/chat/rules";
import { Button } from "@/app/_ui/button";
import { retentionLabel, retentionStart } from "@/app/_ui/chat/retention-text";
import { SettingsRow } from "@/app/_ui/settings-list";
import { TrashDaysForm } from "@/app/_ui/trash-days-form";
import {
  changeChatRetentionAction,
  takeBackChatRetentionAction,
} from "./chat-retention-actions";

const PRESETS = [30, 90, 180, 365, 730, 1826, CHAT_RETENTION_MAX_DAYS];

/** How long messages stay, for an owner. */
export function ChatRetentionSetting({
  workspaceId,
  retention: { days, next, version },
  actionClass,
}: {
  workspaceId: string;
  retention: ChatRetention;
  actionClass: string;
}) {
  return (
    <SettingsRow
      title="Nachrichten aufbewahren"
      actionClass={actionClass}
      action={
        <TrashDaysForm
          inline
          action={changeChatRetentionAction.bind(null, workspaceId)}
          label="Nachrichten aufbewahren"
          presets={PRESETS}
          days={next?.days ?? days ?? "unlimited"}
          version={String(version)}
          min={CHAT_RETENTION_MIN_DAYS}
          max={CHAT_RETENTION_MAX_DAYS}
          unlimited
          confirmLabel="Verkürzung bestätigen"
        />
      }
    >
      <p>
        So lange bleiben Nachrichten in Channels und Direktnachrichten, mit
        Dateien, die nur zum Chat gehören. Ein Thread zählt nach seiner letzten
        Antwort. Eine kürzere Dauer gilt erst nach sieben Tagen. Gelöschtes
        verschwindet aus Qatlas One sofort, aus Sicherungen mit deren Ablauf.
      </p>
      {next && (
        <form action={takeBackChatRetentionAction.bind(null, workspaceId)}>
          <p className="text-fg">
            {retentionStart(next)} gilt: {retentionLabel(next.days)}. Bis dahin
            gilt: {retentionLabel(days)}.
          </p>
          <Button type="submit" className="mt-1">
            Verkürzung zurücknehmen
          </Button>
        </form>
      )}
    </SettingsRow>
  );
}
