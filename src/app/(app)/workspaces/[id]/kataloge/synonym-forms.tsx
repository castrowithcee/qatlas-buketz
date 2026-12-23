"use client";

import { useActionState } from "react";
import type { Synonym } from "@/lib/search/synonyms";
import { Button } from "@/app/_ui/button";
import { useDraft } from "@/app/_ui/draft";
import { Notice, SubmitButton, TextArea } from "@/app/_ui/form";
import {
  changeSynonymAction,
  createSynonymAction,
  deleteSynonymAction,
} from "./actions";

const LABEL = "Begriffe (je Zeile einer, mindestens zwei)";

export function CreateSynonymForm({ workspaceId }: { workspaceId: string }) {
  const [state, action, pending] = useActionState(createSynonymAction, null);
  return (
    <form action={action} className="flex flex-col gap-3">
      <input type="hidden" name="workspaceId" value={workspaceId} />
      {/* Empty rather than undefined, so that the reset after success does not bring back an error's text. */}
      <TextArea
        label={`Neue Synonyme: ${LABEL}`}
        name="terms"
        defaultValue={state?.terms ?? ""}
        autoComplete="off"
        required
        rows={3}
      />
      {state && <Notice tone={state.tone}>{state.message}</Notice>}
      <SubmitButton busy={pending}>Synonyme anlegen</SubmitButton>
    </form>
  );
}

export function ChangeSynonymForm({
  workspaceId,
  synonym,
}: {
  workspaceId: string;
  synonym: Synonym;
}) {
  const [state, action, pending] = useActionState(changeSynonymAction, null);
  const latest = {
    version: synonym.version,
    terms: synonym.terms.join("\n"),
  };
  const { shown, form } = useDraft(latest, {
    answer: state,
    unsaved:
      state?.terms === undefined ? null : { ...latest, terms: state.terms },
    fields: (next) => ({ terms: [next.terms] }),
  });
  return (
    <form {...form} action={action} className="flex flex-col gap-2">
      <input type="hidden" name="workspaceId" value={workspaceId} />
      <input type="hidden" name="synonymId" value={synonym.id} />
      <input type="hidden" name="version" value={shown.version} />
      <TextArea
        label={LABEL}
        name="terms"
        defaultValue={shown.terms}
        autoComplete="off"
        required
      />
      {state && <Notice tone={state.tone}>{state.message}</Notice>}
      <Button
        type="submit"
        disabled={pending}
        aria-label={`Speichern: ${synonym.terms[0]}`}
        className="self-start text-sm"
      >
        Speichern
      </Button>
    </form>
  );
}

export function DeleteSynonymForm({
  workspaceId,
  synonym,
}: {
  workspaceId: string;
  synonym: Synonym;
}) {
  const [state, action, pending] = useActionState(deleteSynonymAction, null);
  return (
    <details>
      <summary className="min-h-target flex cursor-pointer items-center text-sm underline">
        Löschen
      </summary>
      <form action={action} className="flex flex-col items-start gap-2">
        <input type="hidden" name="workspaceId" value={workspaceId} />
        <input type="hidden" name="synonymId" value={synonym.id} />
        <input type="hidden" name="version" value={synonym.version} />
        <p className="text-sm">Der Eintrag wird endgültig gelöscht.</p>
        <Button
          type="submit"
          look="danger"
          disabled={pending}
          aria-label={`Endgültig löschen: ${synonym.terms[0]}`}
          className="text-sm"
        >
          Endgültig löschen
        </Button>
        {state && <Notice tone={state.tone}>{state.message}</Notice>}
      </form>
    </details>
  );
}
