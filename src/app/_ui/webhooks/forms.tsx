"use client";

import {
  useActionState,
  useEffect,
  useId,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { Button } from "@/app/_ui/button";
import { useDraft } from "@/app/_ui/draft";
import { Field, Notice, SubmitButton } from "@/app/_ui/form";
import { Icon } from "@/app/_ui/icons";
import { flatList } from "@/app/_ui/property";
import { Sheet } from "@/app/_ui/sheet";
import { WEBHOOK_URL_MAX_LENGTH, type PauseReason } from "@/lib/webhooks/rules";
import {
  DeliveryLog,
  type DeliveryPage,
  type LogActions,
} from "./delivery-log";

/** What the forms of the webhooks of a project and of a base share. */

export type WebhookInput = { url: string };

export type WebhookFormState<Input extends WebhookInput = WebhookInput> = {
  tone: "info" | "error";
  message: string;
  /** The input the message belongs to. */
  field?: "url" | "events" | "tableIds";
  /** What was entered and not accepted. */
  entered?: Input;
  /** The only time the secret leaves the server. */
  secret?: string;
} | null;

export type WebhookBase = {
  id: string;
  url: string;
  active: boolean;
  pauseReason: PauseReason | null;
  account: { id: string; name: string };
  version: number;
  log: DeliveryPage;
};

type FormAction<Input extends WebhookInput> = (
  previous: WebhookFormState<Input>,
  form: FormData,
) => Promise<WebhookFormState<Input>>;

export type WebhookActions<Input extends WebhookInput> = LogActions & {
  create: FormAction<Input>;
  change: FormAction<Input>;
  setActive: FormAction<Input>;
  /** Null once deleted, else why not. */
  remove: (webhookId: string, version: number) => Promise<string | null>;
};

/** What the webhooks of one kind of place have of their own. */
export type WebhookKind<
  Input extends WebhookInput,
  View extends WebhookBase,
> = {
  /** The hidden input that names the place. */
  place: { name: string; id: string };
  actions: WebhookActions<Input>;
  pauseLabels: Record<PauseReason, string>;
  empty: Input;
  inputOf: (webhook: View) => Input;
  /** The texts of the inputs by name, see useDraft. */
  fields: (input: Input) => Record<string, string[]>;
  /** What follows the address in a form. */
  choices: (
    shown: Input,
    state: WebhookFormState<Input>,
    webhook: View | null,
  ) => ReactNode;
  /** The lines of the list that say what it reports. */
  summary: (webhook: View) => ReactNode;
};

/** A group of checkboxes with a refusal right at it. */
export function Choices({
  legend,
  name,
  state,
  className,
  children,
}: {
  legend: string;
  name: "events" | "tableIds";
  state: WebhookFormState;
  className?: string;
  children: ReactNode;
}) {
  const id = useId();
  const refused = state?.field === name;
  return (
    <fieldset
      className={`border-line rounded-box flex min-w-0 flex-col border p-3 ${className ?? ""}`}
      aria-describedby={refused ? id : undefined}
    >
      <legend className="px-1 text-sm">{legend}</legend>
      {children}
      {refused && (
        <div id={id}>
          <Notice tone="error">{state.message}</Notice>
        </div>
      )}
    </fieldset>
  );
}

function Address({ url, state }: { url: string; state: WebhookFormState }) {
  const id = useId();
  const refused = state?.field === "url";
  return (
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
        aria-invalid={refused || undefined}
        aria-describedby={refused ? id : undefined}
      />
      {refused && (
        <div id={id}>
          <Notice tone="error">{state.message}</Notice>
        </div>
      )}
    </div>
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

export function CreateWebhookForm<
  Input extends WebhookInput,
  View extends WebhookBase,
>({ kind }: { kind: WebhookKind<Input, View> }) {
  const [state, action, pending] = useActionState(kind.actions.create, null);
  const { shown, form } = useDraft(kind.empty, {
    answer: state,
    unsaved: state?.entered ?? null,
    fields: kind.fields,
  });
  return (
    <form {...form} action={action} className="flex flex-col gap-4">
      <input type="hidden" name={kind.place.name} value={kind.place.id} />
      <Address url={shown.url} state={state} />
      {kind.choices(shown, state, null)}
      {state && !state.field && (
        <Notice tone={state.tone}>{state.message}</Notice>
      )}
      {state?.secret && <Secret key={state.secret} secret={state.secret} />}
      <SubmitButton busy={pending}>Webhook anlegen</SubmitButton>
    </form>
  );
}

function ChangeForm<Input extends WebhookInput, View extends WebhookBase>({
  kind,
  webhook,
}: {
  kind: WebhookKind<Input, View>;
  webhook: View;
}) {
  const [state, action, pending] = useActionState(kind.actions.change, null);
  const latest = { ...kind.inputOf(webhook), version: webhook.version };
  const { shown, form } = useDraft(latest, {
    answer: state,
    unsaved: state?.entered
      ? { ...state.entered, version: webhook.version }
      : null,
    fields: kind.fields,
  });
  return (
    <form {...form} action={action} className="flex flex-col gap-4">
      <input type="hidden" name={kind.place.name} value={kind.place.id} />
      <input type="hidden" name="webhookId" value={webhook.id} />
      <input type="hidden" name="version" value={shown.version} />
      <Address url={shown.url} state={state} />
      {kind.choices(shown, state, webhook)}
      {state && !state.field && (
        <Notice tone={state.tone}>{state.message}</Notice>
      )}
      <Button type="submit" disabled={pending} className="self-start text-sm">
        Speichern
      </Button>
    </form>
  );
}

function ActiveForm<Input extends WebhookInput, View extends WebhookBase>({
  kind,
  webhook,
}: {
  kind: WebhookKind<Input, View>;
  webhook: View;
}) {
  const [state, action, pending] = useActionState(kind.actions.setActive, null);
  return (
    <form action={action} className="flex flex-col items-start gap-2">
      <input type="hidden" name={kind.place.name} value={kind.place.id} />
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
  removeWebhook,
  webhook,
  onRemoved,
}: {
  removeWebhook: WebhookActions<never>["remove"];
  webhook: WebhookBase;
  onRemoved: (url: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [refusal, setRefusal] = useState<string | null>(null);

  async function remove() {
    setBusy(true);
    const answer = await removeWebhook(webhook.id, webhook.version).catch(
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

export function WebhookList<
  Input extends WebhookInput,
  View extends WebhookBase,
>({
  kind,
  selfId,
  webhooks,
}: {
  kind: WebhookKind<Input, View>;
  selfId: string;
  webhooks: View[];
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
        <ul aria-label="Webhooks" className={flatList}>
          {webhooks.map((webhook) => (
            <li key={webhook.id} className="flex flex-col gap-3 py-3">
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
                      : `Pausiert: ${kind.pauseLabels[webhook.pauseReason ?? "manual"]}`}
                  </span>
                </p>
                {kind.summary(webhook)}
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
                <ActiveForm kind={kind} webhook={webhook} />
                <RemoveWebhook
                  removeWebhook={kind.actions.remove}
                  webhook={webhook}
                  onRemoved={(url) => setRemoved(`Webhook an ${url} gelöscht.`)}
                />
              </div>
              <DeliveryLog
                actions={kind.actions}
                webhookId={webhook.id}
                url={webhook.url}
                first={webhook.log}
              />
              <details>
                <summary className="min-h-target flex cursor-pointer items-center text-sm underline">
                  Bearbeiten
                </summary>
                <ChangeForm kind={kind} webhook={webhook} />
              </details>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}
