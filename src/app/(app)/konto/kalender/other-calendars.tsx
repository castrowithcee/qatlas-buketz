"use client";

import { useRouter } from "next/navigation";
import {
  startTransition,
  useActionState,
  useEffect,
  useState,
  type FormEvent,
} from "react";
import { Button } from "@/app/_ui/button";
import { SwitchMark } from "@/app/_ui/choice";
import { ColorDot, ColorSelect } from "@/app/_ui/color";
import { ConfirmSheet } from "@/app/_ui/confirm-sheet";
import { Field, Notice, SubmitButton } from "@/app/_ui/form";
import { FormSheet } from "@/app/_ui/form-sheet";
import { SettingsList, SettingsRow } from "@/app/_ui/settings-list";
import type { OtherCalendar } from "@/lib/calendars/other";
import {
  MAX_OTHER_CALENDARS,
  OTHER_CALENDAR_NAME_MAX,
} from "@/lib/calendars/other-rules";
import {
  addOtherCalendarAction,
  changeOtherCalendarAction,
  removeOtherCalendarAction,
  syncOtherCalendarAction,
} from "./other-actions";
import { ERROR_TEXTS } from "./other-texts";

/** Waits before looking again while a comparison runs. */
const POLL_MS = [2_000, 3_000, 5_000, 8_000, 13_000, 20_000, 30_000];

/** Whether a calendar with its comparison still runs after all the looking. */
function useFollowSync(calendars: OtherCalendar[]) {
  const router = useRouter();
  const syncing = calendars
    .filter((one) => one.syncing)
    .map((one) => one.id)
    .join(" ");
  const [gaveUp, setGaveUp] = useState<string | null>(null);
  useEffect(() => {
    if (!syncing) return;
    let attempt = 0;
    let timer: ReturnType<typeof setTimeout>;
    const wait = () => {
      timer = setTimeout(() => {
        router.refresh();
        if (++attempt < POLL_MS.length) wait();
        else setGaveUp(syncing);
      }, POLL_MS[attempt]);
    };
    wait();
    return () => clearTimeout(timer);
  }, [syncing, router]);
  return syncing !== "" && gaveUp === syncing;
}

function Row({
  calendar,
  synced,
  onEdit,
  onRemove,
}: {
  calendar: OtherCalendar;
  /** When it last worked, written out. */
  synced: string | null;
  onEdit: () => void;
  onRemove: () => void;
}) {
  const { id, name, color, shown, host, syncing, error, paused } = calendar;
  const [busy, setBusy] = useState(false);
  const [refused, setRefused] = useState<string | null>(null);
  const run = (action: () => Promise<string | null>) => {
    setBusy(true);
    startTransition(async () => {
      setRefused(await action());
      setBusy(false);
    });
  };
  return (
    <SettingsRow
      icon={<ColorDot color={color} />}
      title={name}
      action={
        <div className="flex flex-wrap items-center justify-end gap-2">
          <button
            type="button"
            role="switch"
            aria-checked={shown}
            aria-label={`${name} zeigen`}
            disabled={busy}
            onClick={() =>
              run(() => changeOtherCalendarAction(id, { shown: !shown }))
            }
            className="rounded-control pointer-coarse:min-h-target pointer-coarse:min-w-target flex min-h-9 cursor-pointer items-center justify-center"
          >
            <SwitchMark on={shown} />
          </button>
          <Button
            disabled={busy || syncing}
            aria-label={`${name} jetzt abgleichen`}
            onClick={() => run(() => syncOtherCalendarAction(id))}
          >
            Jetzt abgleichen
          </Button>
          <Button aria-label={`${name} ändern`} onClick={onEdit}>
            Ändern
          </Button>
          <Button
            look="danger"
            aria-label={`${name} entfernen`}
            onClick={onRemove}
          >
            Entfernen
          </Button>
        </div>
      }
    >
      <p>{host ?? "Adresse nicht lesbar"}</p>
      <p>
        {synced ? `Zuletzt abgeglichen: ${synced}` : "Noch nie abgeglichen."}
      </p>
      <p role="status">{syncing && "Wird abgeglichen …"}</p>
      {!syncing && error && (
        <p className="text-negative">{ERROR_TEXTS[error]}</p>
      )}
      {!syncing && paused && (
        <p>
          Pausiert, weil der Abgleich lange scheiterte. „Jetzt abgleichen“
          startet ihn wieder.
        </p>
      )}
      {refused && <Notice tone="error">{refused}</Notice>}
    </SettingsRow>
  );
}

function AddForm() {
  const [state, action, pending] = useActionState(addOtherCalendarAction, null);
  const invalid = (field: string) =>
    state?.field === field
      ? { "aria-invalid": true, "aria-describedby": "other-calendar-error" }
      : {};
  const error = (field: string) =>
    state?.field === field && (
      <p
        id="other-calendar-error"
        role="alert"
        className="text-negative text-sm"
      >
        {state.message}
      </p>
    );
  // The action of a form resets it, also after a refusal.
  const send = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    startTransition(() => action(form));
  };
  return (
    <div className="flex flex-col gap-2">
      <form
        key={state?.added ?? "new"}
        action={action}
        onSubmit={send}
        className="flex max-w-md flex-col items-start gap-3"
      >
        <div className="flex w-full flex-col gap-1">
          <Field
            label="Name (freiwillig, sonst der Name des Servers)"
            name="name"
            maxLength={OTHER_CALENDAR_NAME_MAX}
            autoComplete="off"
            {...invalid("name")}
          />
          {error("name")}
        </div>
        <div className="flex w-full flex-col gap-1">
          <Field
            label="Adresse des Kalenders, endet meist auf .ics"
            name="address"
            autoComplete="off"
            autoCapitalize="none"
            spellCheck={false}
            {...invalid("address")}
          />
          {error("address")}
        </div>
        <ColorSelect value="blue" />
        {error("color")}
        <SubmitButton busy={pending}>Hinzufügen</SubmitButton>
      </form>
      {state && !state.field && (
        <Notice tone={state.added ? "info" : "error"}>{state.message}</Notice>
      )}
    </div>
  );
}

export function OtherCalendars({
  calendars,
  synced,
}: {
  calendars: OtherCalendar[];
  /** By calendar id. */
  synced: Record<string, string | null>;
}) {
  const stopped = useFollowSync(calendars);
  const [editing, setEditing] = useState<OtherCalendar | null>(null);
  const [removing, setRemoving] = useState<OtherCalendar | null>(null);
  const [error, setError] = useState<string>();
  return (
    <div className="flex flex-col gap-4">
      {calendars.length > 0 && (
        <SettingsList label="Andere Kalender">
          {calendars.map((calendar) => (
            <Row
              key={calendar.id}
              calendar={calendar}
              synced={synced[calendar.id] ?? null}
              onEdit={() => {
                setError(undefined);
                setEditing(calendar);
              }}
              onRemove={() => setRemoving(calendar)}
            />
          ))}
        </SettingsList>
      )}
      {stopped && (
        <Notice>Der Abgleich dauert noch. Lade die Seite später neu.</Notice>
      )}
      {calendars.length >= MAX_OTHER_CALENDARS ? (
        <p className="text-muted text-sm">
          Mehr als {MAX_OTHER_CALENDARS} Kalender gehen nicht. Entferne einen,
          um einen neuen einzutragen.
        </p>
      ) : (
        <AddForm />
      )}
      {editing && (
        <FormSheet
          title="Kalender ändern"
          submit="Speichern"
          error={error}
          onClose={() => setEditing(null)}
          onSend={async (form) => {
            const refused = await changeOtherCalendarAction(editing.id, {
              name: String(form.get("name")),
              color: String(form.get("color")),
            });
            if (refused) setError(refused);
            else setEditing(null);
          }}
        >
          <Field
            label="Name"
            name="name"
            defaultValue={editing.name}
            maxLength={OTHER_CALENDAR_NAME_MAX}
            autoComplete="off"
          />
          <ColorSelect value={editing.color} />
        </FormSheet>
      )}
      {removing && (
        <ConfirmSheet
          title="Kalender entfernen?"
          confirm="Entfernen"
          onClose={() => setRemoving(null)}
          onConfirm={() => {
            const { id } = removing;
            setRemoving(null);
            startTransition(() => removeOtherCalendarAction(id));
          }}
        >
          {removing.name} verschwindet aus deinen Kalenderansichten. Zum
          Wiedereintragen brauchst du die Adresse.
        </ConfirmSheet>
      )}
    </div>
  );
}
