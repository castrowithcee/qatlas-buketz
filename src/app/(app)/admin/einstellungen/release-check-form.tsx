"use client";

import { useActionState } from "react";
import { Check } from "@/app/_ui/choice";
import { useDraft } from "@/app/_ui/draft";
import { Notice, SubmitButton } from "@/app/_ui/form";
import { changeReleaseCheckAction } from "./actions";

export function ReleaseCheckForm({
  enabled,
  version,
}: {
  enabled: boolean;
  version: string | null;
}) {
  const [state, action, pending] = useActionState(
    changeReleaseCheckAction,
    null,
  );
  const { shown, form } = useDraft(
    { enabled, version },
    {
      answer: state,
      unsaved: state?.entered,
      fields: (next) => ({ enabled: next.enabled ? ["on"] : [] }),
    },
  );
  return (
    <form {...form} action={action} className="flex flex-col gap-3">
      <input type="hidden" name="version" value={shown.version ?? ""} />
      <p id="release-check-hint" className="text-muted text-sm">
        Buketz fragt dafür einmal am Tag bei GitHub nach. Übertragen wird nur
        diese Anfrage, GitHub sieht dabei die Internetadresse des Servers.
        Abgeschaltet fragt Buketz nicht nach und zeigt keinen Hinweis.
      </p>
      <Check
        name="enabled"
        value="on"
        defaultChecked={shown.enabled}
        aria-describedby="release-check-hint"
      >
        Nach neuen Versionen suchen
      </Check>
      {state && <Notice tone={state.tone}>{state.message}</Notice>}
      <SubmitButton busy={pending}>Speichern</SubmitButton>
    </form>
  );
}
