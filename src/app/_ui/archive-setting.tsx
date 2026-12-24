"use client";

import { useActionState, startTransition, useState } from "react";
import type { PagePlace } from "@/lib/pages";
import { Button } from "./button";
import { HiddenInputs } from "./field-admin";
import { Notice } from "./form";
import { placeInputs } from "./setting";
import { ArchiveProjectConfirm, KINDS } from "./sidebar-actions";

type State = { tone: "info" | "error"; message: string } | null;
/** The actions of both kinds, which do not look at their previous state. */
type Archive = (previous: State, form: FormData) => Promise<State>;

/** Archives a project or teamspace. Only a teamspace comes back. */
export function ArchiveSetting({
  place,
  name,
  version,
  archived,
}: {
  place: PagePlace;
  name: string;
  version: number;
  archived: boolean;
}) {
  const [state, action, pending] = useActionState(
    KINDS[place.kind].archive as Archive,
    null,
  );
  const [asked, setAsked] = useState<FormData | null>(null);
  const isProject = place.kind === "project";
  return (
    <form
      action={action}
      onSubmit={(event) => {
        if (!isProject) return;
        event.preventDefault();
        setAsked(new FormData(event.currentTarget));
      }}
      className="flex flex-col gap-2 text-sm"
    >
      <HiddenInputs
        values={{
          ...placeInputs(place),
          version: String(version),
          archived: String(!archived),
        }}
      />
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <p className="text-muted min-w-0 flex-1 basis-60">
          {isProject
            ? archived
              ? "Das Projekt ist archiviert."
              : "Archiviert bleibt es lesbar. Zurückholen lässt es sich nicht."
            : archived
              ? "Der Teamspace steht im Archiv und lässt sich zurückholen."
              : "Archiviert erscheint er nur noch im Archiv und lässt sich zurückholen."}
        </p>
        {!(isProject && archived) && (
          <Button type="submit" disabled={pending}>
            {archived ? "Zurückholen" : "Archivieren"}
          </Button>
        )}
      </div>
      {state && <Notice tone={state.tone}>{state.message}</Notice>}
      {asked && (
        <ArchiveProjectConfirm
          name={name}
          onClose={() => setAsked(null)}
          onConfirm={() => {
            setAsked(null);
            startTransition(() => action(asked));
          }}
        />
      )}
    </form>
  );
}
