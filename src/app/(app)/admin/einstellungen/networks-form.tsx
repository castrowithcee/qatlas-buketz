"use client";

import { useActionState } from "react";
import { useDraft } from "@/app/_ui/draft";
import { Notice, SubmitButton, TextArea } from "@/app/_ui/form";
import { changeAllowedNetworksAction } from "./actions";

export function NetworksForm({
  networks,
  version,
}: {
  networks: string;
  version: string | null;
}) {
  const [state, action, pending] = useActionState(
    changeAllowedNetworksAction,
    null,
  );
  const { shown, form } = useDraft(
    { networks, version },
    {
      answer: state,
      unsaved: state?.entered,
      fields: (next) => ({ networks: [next.networks] }),
    },
  );
  const failed = state?.tone === "error";
  return (
    <form {...form} action={action} className="flex flex-col gap-3">
      <input type="hidden" name="version" value={shown.version ?? ""} />
      <p id="networks-hint" className="text-muted text-sm">
        Webhooks erreichen nur öffentliche Adressen. Netze in diesem Feld sind
        zusätzlich erlaubt, zum Beispiel 192.168.1.0/24. Wer ein Projekt
        verwaltet, kann dann Anfragen an alle Rechner in diesen Netzen schicken.
        Immer gesperrt bleiben Loopback, Link-Local, Metadaten-Dienste und
        Multicast.
      </p>
      <TextArea
        label="Erlaubte private Netze, eines je Zeile"
        name="networks"
        defaultValue={shown.networks}
        autoComplete="off"
        autoCapitalize="none"
        spellCheck={false}
        aria-invalid={failed || undefined}
        aria-describedby={
          failed ? "networks-error networks-hint" : "networks-hint"
        }
      />
      {state && (
        <div id={failed ? "networks-error" : undefined}>
          <Notice tone={state.tone}>{state.message}</Notice>
        </div>
      )}
      <SubmitButton busy={pending}>Speichern</SubmitButton>
    </form>
  );
}
