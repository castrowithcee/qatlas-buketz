"use client";

import { useActionState, useEffect, useId, useRef, useState } from "react";
import { Button } from "@/app/_ui/button";
import { Check } from "@/app/_ui/choice";
import { useDraft } from "@/app/_ui/draft";
import { Field, Notice, SubmitButton } from "@/app/_ui/form";
import { Icon } from "@/app/_ui/icons";
import { Sheet } from "@/app/_ui/sheet";
import {
  WEBHOOK_EVENTS,
  WEBHOOK_URL_MAX_LENGTH,
  type PauseReason,
  type WebhookEvent,
} from "@/lib/webhooks/rules";
import {
  changeWebhookAction,
  createWebhookAction,
  removeWebhookAction,
  setActiveAction,
  type WebhookFormState,
} from "./actions";
import type { DeliveryItem } from "./delivery-data";
import { DeliveryLog } from "./delivery-log";
import { EVENT_LABELS, PAUSE_LABELS } from "./labels";

export type WebhookView = {
  id: string;
  url: string;
  events: WebhookEvent[];
  active: boolean;
  pauseReason: PauseReason | null;
  account: { id: string; name: string };
  version: number;
  log: { items: DeliveryItem[]; next: string | null };
};

/** Address and events, with a refusal right at the input it is about. */
function Inputs({
  url,
  events,
  state,
}: {
  url: string;
  events: WebhookEvent[];
  state: WebhookFormState;
}) {
  const id = useId();
  const error = (name: "url" | "events") =>
    state?.field === name && (
      <div id={`${id}-${name}`}>
        <Notice tone="error">{state.message}</Notice>
      </div>
    );
  return (
    <>
      <div className="flex flex-col gap-2">
        <Field
          label="Adresse des Empfängers"
          name="url"
          type="url"
          inputMode="url"
          autoComplete="off"
          required
          maxLength={WEBHOOK_URL_MAX_LENGTH}
          defaultValue={url}
          aria-invalid={state?.field === "url" || undefined}
          aria-describedby={state?.field === "url" ? `${id}-url` : undefined}
        />
        {error("url")}
      </div>
      <fieldset
        className="border-line rounded-box flex min-w-0 flex-col border p-3"
        aria-describedby={
          state?.field === "events" ? `${id}-events` : undefined
        }
      >
        <legend className="px-1 text-sm">Ereignisse</legend>
        {WEBHOOK_EVENTS.map((event) => (
          <Check
            key={event}
            name="events"
            value={event}
            defaultChecked={events.includes(event)}
          >
            {EVENT_LABELS[event]}
          </Check>
        ))}
        {error("events")}
      </fieldset>
    </>
  );
}

function Secret({ secret }: { secret: string }) {
  const [copied, setCopied] = useState("");
  async function copy() {
    try {
      await navigator.clipboard.writeText(secret);
      setCopied("Kopiert.");
    } catch {
      setCopied("Kopieren ging nicht. Markiere den Text und kopiere ihn.");
    }
  }
  return (
    <div className="border-control rounded-box flex flex-col items-start gap-2 border p-3">
      <p className="text-sm">
        Das ist das Geheimnis, mit dem der Empfänger die Signatur prüft. Kopiere
        es jetzt. Danach lässt es sich nicht mehr abrufen.
      </p>
      <code
        data-testid="new-secret"
        className="block max-w-full text-sm break-all select-all"
      >
        {secret}
      </code>
      <Button onClick={copy} className="text-sm noscript:hidden">
        Geheimnis kopieren
      </Button>
      <p role="status" className="text-sm">
        {copied}
      </p>
    </div>
  );
}

export function CreateWebhookForm({ projectId }: { projectId: string }) {
  const [state, action, pending] = useActionState(createWebhookAction, null);
  const empty: { url: string; events: WebhookEvent[] } = {
    url: "",
    events: [],
  };
  const { shown, form } = useDraft(empty, {
    answer: state,
    unsaved: state?.entered ?? null,
    fields: (next) => ({ url: [next.url], events: next.events }),
  });
  return (
    <form {...form} action={action} className="flex flex-col gap-4">
      <input type="hidden" name="projectId" value={projectId} />
      <Inputs url={shown.url} events={shown.events} state={state} />
      {state && !state.field && (
        <Notice tone={state.tone}>{state.message}</Notice>
      )}
      {state?.secret && <Secret key={state.secret} secret={state.secret} />}
      <SubmitButton busy={pending}>Webhook anlegen</SubmitButton>
    </form>
  );
}

function ChangeForm({
  projectId,
  webhook,
}: {
  projectId: string;
  webhook: WebhookView;
}) {
  const [state, action, pending] = useActionState(changeWebhookAction, null);
  const latest = {
    version: webhook.version,
    url: webhook.url,
    events: webhook.events,
  };
  const { shown, form } = useDraft(latest, {
    answer: state,
    unsaved: state?.entered
      ? { ...state.entered, version: webhook.version }
      : null,
    fields: (next) => ({ url: [next.url], events: next.events }),
  });
  return (
    <form {...form} action={action} className="flex flex-col gap-4">
      <input type="hidden" name="projectId" value={projectId} />
      <input type="hidden" name="webhookId" value={webhook.id} />
      <input type="hidden" name="version" value={shown.version} />
      <Inputs url={shown.url} events={shown.events} state={state} />
      {state && !state.field && (
        <Notice tone={state.tone}>{state.message}</Notice>
      )}
      <Button type="submit" disabled={pending} className="self-start text-sm">
        Speichern
      </Button>
    </form>
  );
}

function ActiveForm({
  projectId,
  webhook,
}: {
  projectId: string;
  webhook: WebhookView;
}) {
  const [state, action, pending] = useActionState(setActiveAction, null);
  return (
    <form action={action} className="flex flex-col items-start gap-2">
      <input type="hidden" name="projectId" value={projectId} />
      <input type="hidden" name="webhookId" value={webhook.id} />
      <input type="hidden" name="version" value={webhook.version} />
      <input type="hidden" name="active" value={String(!webhook.active)} />
      <Button type="submit" disabled={pending} className="text-sm">
        {webhook.active ? "Pausieren" : "Fortsetzen"}
      </Button>
      {state && <Notice tone={state.tone}>{state.message}</Notice>}
    </form>
  );
}

function RemoveWebhook({
  projectId,
  webhook,
  onRemoved,
}: {
  projectId: string;
  webhook: WebhookView;
  onRemoved: (url: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [refusal, setRefusal] = useState<string | null>(null);

  async function remove() {
    setBusy(true);
    const answer = await removeWebhookAction(
      projectId,
      webhook.id,
      webhook.version,
    ).catch(
      () =>
        "Das hat nicht geklappt. Prüfe die Verbindung und versuche es erneut.",
    );
    setBusy(false);
    setRefusal(answer);
    if (answer === null) {
      setOpen(false);
      onRemoved(webhook.url);
    }
  }

  return (
    <>
      <Button
        look="danger"
        className="text-sm noscript:hidden"
        onClick={() => {
          setRefusal(null);
          setOpen(true);
        }}
      >
        Löschen
      </Button>
      {open && (
        <Sheet
          title="Webhook löschen"
          onClose={() => setOpen(false)}
          footer={
            <>
              <Button onClick={() => setOpen(false)}>Abbrechen</Button>
              <Button look="danger" onClick={remove} disabled={busy}>
                Endgültig löschen
              </Button>
            </>
          }
        >
          <div className="flex flex-col gap-2 text-sm">
            <p className="wrap-anywhere">
              Der Webhook an {webhook.url} wird mit Protokoll und wartenden
              Zustellungen gelöscht. Das lässt sich nicht rückgängig machen.
            </p>
            {refusal && <Notice tone="error">{refusal}</Notice>}
          </div>
        </Sheet>
      )}
    </>
  );
}

export function WebhookList({
  projectId,
  selfId,
  webhooks,
}: {
  projectId: string;
  selfId: string;
  webhooks: WebhookView[];
}) {
  // Above the list: the row of a deleted webhook is gone with its messages.
  const [removed, setRemoved] = useState("");
  const notice = useRef<HTMLParagraphElement>(null);
  // Only once the dialog is gone: nothing behind an open one takes the focus.
  useEffect(() => {
    if (removed) notice.current?.focus();
  }, [removed, webhooks.length]);
  return (
    <>
      <p
        ref={notice}
        role="status"
        tabIndex={-1}
        className="text-sm wrap-anywhere"
      >
        {removed}
      </p>
      {webhooks.length === 0 ? (
        <p className="text-muted text-sm">Noch kein Webhook.</p>
      ) : (
        <ul
          aria-label="Webhooks"
          className="divide-line border-line rounded-box divide-y border"
        >
          {webhooks.map((webhook) => (
            <li key={webhook.id} className="flex flex-col gap-3 p-3">
              <h3 className="font-semibold wrap-anywhere">{webhook.url}</h3>
              <div className="flex flex-col gap-1 text-sm">
                <p className="flex items-start gap-2">
                  <Icon
                    name={webhook.active ? "check" : "warning"}
                    className="mt-0.5 size-4 shrink-0"
                  />
                  <span className="min-w-0 break-words">
                    {webhook.active
                      ? "Aktiv"
                      : `Pausiert: ${PAUSE_LABELS[webhook.pauseReason ?? "manual"]}`}
                  </span>
                </p>
                <p>
                  Ereignisse:{" "}
                  {webhook.events
                    .map((event) => EVENT_LABELS[event])
                    .join(", ")}
                </p>
                <p className="break-words">
                  Läuft mit den Rechten von {webhook.account.name}
                  {webhook.account.id === selfId && " (dir)"}.
                </p>
                {webhook.account.id !== selfId && (
                  <p className="text-muted">
                    Änderst du ihn, pausierst du ihn oder setzt du ihn fort,
                    läuft er danach mit deinen Rechten. Was noch wartet, wird
                    dann verworfen.
                  </p>
                )}
                {webhook.active && (
                  <p className="text-muted">
                    Beim Pausieren wird verworfen, was noch auf Zustellung
                    wartet.
                  </p>
                )}
              </div>
              <div className="flex flex-wrap items-start gap-2">
                <ActiveForm projectId={projectId} webhook={webhook} />
                <RemoveWebhook
                  projectId={projectId}
                  webhook={webhook}
                  onRemoved={(url) => setRemoved(`Webhook an ${url} gelöscht.`)}
                />
              </div>
              <DeliveryLog
                projectId={projectId}
                webhookId={webhook.id}
                url={webhook.url}
                first={webhook.log}
              />
              <details>
                <summary className="min-h-target flex cursor-pointer items-center text-sm underline">
                  Bearbeiten
                </summary>
                <ChangeForm projectId={projectId} webhook={webhook} />
              </details>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}
