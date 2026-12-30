"use client";

import { useActionState, useRef } from "react";
import { SwitchMark } from "@/app/_ui/choice";
import { SaveBar, SaveMark } from "@/app/_ui/save-state";
import { outcomeOf, useSave } from "@/app/_ui/use-save";
import type {
  NotificationEvent,
  NotificationSetting,
} from "@/lib/notifications/rules";
import { saveNotificationSettingAction } from "./actions";

const LABELS: Record<NotificationEvent, string> = {
  mention: "Erwähnung",
  assignment: "Zuweisung an mich",
  comment: "Kommentar an eigenen oder beobachteten Aufgaben und Einträgen",
  status: "Status geändert an eigenen oder beobachteten Aufgaben",
  new_task: "Neue Aufgabe in beobachteten Projekten",
  page_change: "Änderung an beobachteten Seiten",
  deadline_near: "Deadline rückt näher",
  deadline_overdue: "Deadline überschritten",
  automation: "Hinweis einer Regel",
  token_expiry:
    "Ein Token von dir oder einem Agent des Workspace läuft bald ab",
  page_review: "Seite erneut prüfen",
  chat_direct: "Direktnachricht",
  chat_mention: "Erwähnung im Chat",
  chat_reply: "Antwort in einem Thread, an dem ich beteiligt bin",
};

const CHANNELS = {
  inApp: { head: "App", suffix: "in der App" },
  onPhone: { head: "Handy", suffix: "auf dem Handy" },
} as const;
type Channel = keyof typeof CHANNELS;

/** Width of one column, the same for the head and the switches. */
const column = "flex w-14 flex-col items-center";

function Switch({
  accountId,
  event,
  channel,
  value,
}: {
  accountId: string;
  event: NotificationEvent;
  channel: Channel;
  value: boolean;
}) {
  // The browser takes this way before and without JavaScript.
  const [answer, action] = useActionState(saveNotificationSettingAction, null);
  const save = useSave<boolean>({
    key: `${accountId}:notification:${event}:${channel}`,
    value,
    version: 0,
    initial: outcomeOf(answer, value),
    send(next) {
      const form = new FormData();
      form.set("event", event);
      form.set("channel", channel);
      form.set("value", String(next));
      return saveNotificationSettingAction(null, form);
    },
  });
  const on = save.value;
  const button = useRef<HTMLButtonElement>(null);
  return (
    <form
      action={action}
      onSubmit={(submitted) => {
        submitted.preventDefault();
        // The other submit button sends a failed input again as it is.
        const { submitter } = submitted.nativeEvent as SubmitEvent;
        if (submitter === button.current) save.edit(!on);
        save.save();
      }}
      className="contents"
    >
      <input type="hidden" name="event" value={event} />
      <input type="hidden" name="channel" value={channel} />
      <div className={column}>
        <span aria-hidden="true" className="text-muted @min-[18rem]:hidden">
          {CHANNELS[channel].head}
        </span>
        <button
          ref={button}
          type="submit"
          role="switch"
          aria-checked={on}
          aria-label={`${LABELS[event]} ${CHANNELS[channel].suffix}`}
          name="value"
          value={String(!on)}
          className="flex size-[44px] items-center justify-center"
        >
          <SwitchMark on={on} />
        </button>
        <SaveMark
          compact="always"
          state={save.sending ? "saving" : save.state}
        />
      </div>
      {/* Below both switches; empty unless saving failed. */}
      <div className="order-last w-full empty:hidden">
        {save.unsent && !save.sending && (
          <SaveBar save={save} trigger={button} />
        )}
      </div>
    </form>
  );
}

/** Per event a row with a switch for the app and, if the instance sends to phones, for the phone. */
export function EventSwitches({
  accountId,
  settings,
  phone,
}: {
  accountId: string;
  settings: NotificationSetting[];
  phone: boolean;
}) {
  const channels: Channel[] = phone ? ["inApp", "onPhone"] : ["inApp"];
  return (
    <div className="@container text-sm">
      <div
        aria-hidden="true"
        className="text-muted hidden justify-end gap-2 @min-[18rem]:flex"
      >
        {channels.map((channel) => (
          <span key={channel} className={column}>
            {CHANNELS[channel].head}
          </span>
        ))}
      </div>
      {[false, true].map((isChat) => {
        const rows = settings.filter(
          ({ event }) => event.startsWith("chat_") === isChat,
        );
        return (
          <div key={String(isChat)}>
            {isChat && rows.length > 0 && (
              <>
                <h3 className="pt-3 font-semibold">Chat</h3>
                <p className="text-muted">
                  Bei Direktnachricht und Antwort im Thread heißt „App“, dass
                  sie in der Zahl am Chat mitzählen. Eine Erwähnung erscheint
                  bei der Glocke.
                </p>
              </>
            )}
            <ul className="divide-line divide-y">
              {rows.map((setting) => (
                <li
                  key={setting.event}
                  className="flex flex-wrap items-center gap-x-2 py-1"
                >
                  <span className="min-w-0 flex-1 basis-40 wrap-anywhere">
                    {LABELS[setting.event]}
                  </span>
                  <div className="ml-auto flex flex-wrap justify-end gap-x-2">
                    {channels.map((channel) => (
                      <Switch
                        key={channel}
                        accountId={accountId}
                        event={setting.event}
                        channel={channel}
                        value={setting[channel]}
                      />
                    ))}
                  </div>
                </li>
              ))}
            </ul>
          </div>
        );
      })}
    </div>
  );
}
