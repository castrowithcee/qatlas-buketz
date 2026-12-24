"use client";

import { useActionState } from "react";
import type { PagePlace } from "@/lib/pages";
import { PAGE_TITLE_MAX_LENGTH } from "@/lib/pages/rules";
import { Select } from "./choice";
import { Field, Notice, SubmitButton } from "./form";
import { createPageAction } from "./page-actions";
import { NewPublicNote } from "./public-mark";

export function NewPageForm({
  workspaceId,
  place,
  parentId,
  ancestorIds,
  types,
}: {
  workspaceId: string;
  place: PagePlace;
  /** Null for a top page of the place. */
  parentId: string | null;
  /** The parent and the pages above it, the top one first. */
  ancestorIds: string[];
  types: { id: string; name: string }[];
}) {
  const [state, action, pending] = useActionState(createPageAction, null);
  return (
    // React empties a form after its action. The key fills it with what the action returned.
    <form
      key={state?.attempt ?? 0}
      action={action}
      className="flex flex-col gap-4"
    >
      <input type="hidden" name="workspaceId" value={workspaceId} />
      <input type="hidden" name={`${place.kind}Id`} value={place.id} />
      {parentId && <input type="hidden" name="parentId" value={parentId} />}
      <Field
        label="Titel"
        name="title"
        defaultValue={state?.title}
        autoComplete="off"
        autoFocus
        required
        maxLength={PAGE_TITLE_MAX_LENGTH}
      />
      <Select
        label="Typ"
        name="type"
        options={types}
        defaultValue={state?.type ?? types[0]?.id}
      />
      <NewPublicNote placeId={place.id} ancestorIds={ancestorIds}>
        Diese Seite wird öffentlich lesbar
      </NewPublicNote>
      {state && <Notice tone="error">{state.message}</Notice>}
      <SubmitButton busy={pending}>Seite anlegen</SubmitButton>
    </form>
  );
}
