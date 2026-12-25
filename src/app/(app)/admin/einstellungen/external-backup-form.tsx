"use client";

import { useActionState } from "react";
import { Check } from "@/app/_ui/choice";
import { useDraft } from "@/app/_ui/draft";
import { Notice, SubmitButton } from "@/app/_ui/form";
import { changeExternalBackupAction } from "./actions";

export function ExternalBackupForm({
  external,
  version,
}: {
  external: boolean;
  version: string | null;
}) {
  const [state, action, pending] = useActionState(
    changeExternalBackupAction,
    null,
  );
  const { shown, form } = useDraft(
    { external, version },
    {
      answer: state,
      unsaved: state?.entered,
      fields: (next) => ({ external: next.external ? ["on"] : [] }),
    },
  );
  return (
    <form {...form} action={action} className="flex flex-col gap-3">
      <input type="hidden" name="version" value={shown.version ?? ""} />
      <p id="external-backup-hint" className="text-muted text-sm">
        Sicherst du den Server auf anderem Weg als mit dem Dienst von Buketz,
        kennzeichne das hier. Die Übersicht nennt die Sicherung dann extern und
        warnt nicht.
      </p>
      <Check
        name="external"
        value="on"
        defaultChecked={shown.external}
        aria-describedby="external-backup-hint"
      >
        Diese Instanz wird außerhalb von Buketz gesichert
      </Check>
      {state && <Notice tone={state.tone}>{state.message}</Notice>}
      <SubmitButton busy={pending}>Speichern</SubmitButton>
    </form>
  );
}
