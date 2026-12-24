"use client";

import { useActionState } from "react";
import type { PagePlace } from "@/lib/pages";
import { PAGE_TITLE_MAX_LENGTH } from "@/lib/pages/rules";
import { publicThrough } from "@/lib/shares/public-tree";
import { Select } from "./choice";
import { Field, Notice, SubmitButton } from "./form";
import { Icon } from "./icons";
import { createPageAction } from "./page-actions";
import { usePublicMarks } from "./public-mark";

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
  const isPublic = publicThrough(usePublicMarks(), {
    // It has none yet.
    id: "",
    ancestorIds,
    placeId: place.id,
  });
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
      {isPublic && (
        <p className="bg-notice-soft rounded-box flex items-center gap-2 p-3 text-sm">
          <Icon name="globe" />
          Diese Seite wird öffentlich lesbar
        </p>
      )}
      {state && <Notice tone="error">{state.message}</Notice>}
      <SubmitButton busy={pending}>Seite anlegen</SubmitButton>
    </form>
  );
}
