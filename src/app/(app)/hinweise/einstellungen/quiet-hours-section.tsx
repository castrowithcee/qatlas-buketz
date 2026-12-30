"use client";

import Link from "next/link";
import { useActionState, useRef } from "react";
import { Button } from "@/app/_ui/button";
import { Check, SwitchMark } from "@/app/_ui/choice";
import { SaveBar, SaveMark } from "@/app/_ui/save-state";
import { TimeField } from "@/app/_ui/time-field";
import { useScript } from "@/app/_ui/use-script";
import { outcomeOf, useSave } from "@/app/_ui/use-save";
import { ACCOUNT_PATH } from "@/lib/auth/routes";
import type { QuietHours } from "@/lib/notifications/quiet-hours-rules";
import { saveQuietHoursAction } from "./actions";

const DAYS = [
  ["Mo", "Montag"],
  ["Di", "Dienstag"],
  ["Mi", "Mittwoch"],
  ["Do", "Donnerstag"],
  ["Fr", "Freitag"],
  ["Sa", "Samstag"],
  ["So", "Sonntag"],
] as const;

function formOf({ enabled, days, from, until }: QuietHours) {
  const form = new FormData();
  form.set("enabled", String(enabled));
  for (const day of days) form.append("days", String(day));
  form.set("from", from);
  form.set("until", until);
  return form;
}

/** When the phone stays silent. Every change is saved at once. */
export function QuietHoursSection({
  accountId,
  hours,
  timeZone,
}: {
  accountId: string;
  hours: QuietHours;
  timeZone: string;
}) {
  // The browser takes this way before and without JavaScript.
  const [answer, action] = useActionState(saveQuietHoursAction, null);
  const save = useSave<QuietHours>({
    key: `${accountId}:quiet-hours`,
    value: hours,
    version: 0,
    initial: outcomeOf(answer, hours),
    send: (next) => saveQuietHoursAction(null, formOf(next)),
  });
  const hasScript = useScript();
  const button = useRef<HTMLButtonElement>(null);
  const { enabled, days, from, until } = save.value;

  function change(part: Partial<QuietHours>) {
    save.edit({ ...save.value, ...part });
    save.save();
  }
  /** An input that is empty or cannot be read changes nothing. */
  const changeTime = (name: "from" | "until", time: string) => {
    if (time) change({ [name]: time });
  };

  return (
    <form
      action={action}
      onSubmit={(submitted) => {
        submitted.preventDefault();
        save.save();
      }}
      className="flex flex-col gap-2 text-sm"
    >
      <p className="text-muted">
        In dieser Zeit meldet sich das Handy nicht, bei keiner Benachrichtigung.
        Was dann ankommt, bekommst du danach.
      </p>
      <input type="hidden" name="enabled" value={String(enabled)} />
      <div className="flex items-center gap-2">
        <span className="flex-1">Ruhezeit einschalten</span>
        <SaveMark
          compact="always"
          state={save.sending ? "saving" : save.state}
        />
        <button
          ref={button}
          type={hasScript ? "button" : "submit"}
          name="toggle"
          role="switch"
          aria-checked={enabled}
          aria-label="Ruhezeit einschalten"
          onClick={hasScript ? () => change({ enabled: !enabled }) : undefined}
          className="flex size-[44px] items-center justify-center"
        >
          <SwitchMark on={enabled} />
        </button>
      </div>
      {enabled ? (
        <>
          <fieldset className="flex flex-wrap gap-x-4">
            <legend className="mb-1">Beginnt an</legend>
            {DAYS.map(([short, long], index) => {
              const day = index + 1;
              return (
                <Check
                  key={day}
                  name="days"
                  value={day}
                  aria-label={long}
                  checked={days.includes(day)}
                  onChange={(event) => {
                    const next = event.target.checked
                      ? [...days, day].sort((a, b) => a - b)
                      : days.filter((one) => one !== day);
                    if (next.length > 0) change({ days: next });
                  }}
                >
                  {short}
                </Check>
              );
            })}
          </fieldset>
          {days.length === 1 && (
            <p className="text-muted">Mindestens ein Tag bleibt gewählt.</p>
          )}
          <div className="flex flex-wrap gap-2">
            <TimeField
              label="Von"
              name="from"
              value={from}
              onChange={(event) => changeTime("from", event.target.value)}
            />
            <TimeField
              label="Bis"
              name="until"
              value={until}
              onChange={(event) => changeTime("until", event.target.value)}
            />
          </div>
          {until <= from && (
            <p className="text-muted">
              Sie geht bis zum nächsten Tag um {until} Uhr.
            </p>
          )}
          <p className="text-muted">
            Die Uhrzeiten gelten in der Zeitzone {timeZone}. Du änderst sie in
            deinem{" "}
            <Link href={ACCOUNT_PATH} className="underline">
              Konto
            </Link>
            .
          </p>
        </>
      ) : (
        <>
          {days.map((day) => (
            <input key={day} type="hidden" name="days" value={day} />
          ))}
          <input type="hidden" name="from" value={from} />
          <input type="hidden" name="until" value={until} />
        </>
      )}
      <noscript>
        <Button type="submit">Ruhezeit speichern</Button>
      </noscript>
      {save.unsent && !save.sending && <SaveBar save={save} trigger={button} />}
    </form>
  );
}
