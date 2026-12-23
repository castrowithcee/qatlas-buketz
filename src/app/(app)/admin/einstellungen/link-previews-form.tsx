"use client";

import { useActionState } from "react";
import { Check } from "@/app/_ui/choice";
import { useDraft } from "@/app/_ui/draft";
import { Notice, SubmitButton } from "@/app/_ui/form";
import { changeLinkPreviewsAction } from "./actions";

export function LinkPreviewsForm({
  enabled,
  version,
}: {
  enabled: boolean;
  version: string | null;
}) {
  const [state, action, pending] = useActionState(
    changeLinkPreviewsAction,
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
      <p id="link-previews-hint" className="text-muted text-sm">
        Für eine Vorschau ruft Buketz eine eingefügte Adresse ab. Der fremde
        Server erfährt dadurch diese Adresse. Abgeschaltet ruft Buketz nichts
        ab, vorhandene Vorschauen bleiben sichtbar.
      </p>
      <Check
        name="enabled"
        value="on"
        defaultChecked={shown.enabled}
        aria-describedby="link-previews-hint"
      >
        Vorschauen externer Links abrufen
      </Check>
      {state && <Notice tone={state.tone}>{state.message}</Notice>}
      <SubmitButton busy={pending}>Speichern</SubmitButton>
    </form>
  );
}
