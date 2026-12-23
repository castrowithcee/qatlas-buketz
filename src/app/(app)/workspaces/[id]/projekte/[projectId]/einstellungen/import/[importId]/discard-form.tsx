"use client";

import { useActionState } from "react";
import { Button } from "@/app/_ui/button";
import { Notice } from "@/app/_ui/form";
import { discardAction } from "../actions";

export function DiscardForm({
  workspaceId,
  projectId,
  importId,
  version,
}: {
  workspaceId: string;
  projectId: string;
  importId: string;
  version: number;
}) {
  const [state, action, pending] = useActionState(discardAction, null);
  return (
    <details>
      <summary className="min-h-target flex items-center text-sm underline">
        Import verwerfen
      </summary>
      <form action={action} className="flex flex-col gap-2">
        <input type="hidden" name="workspaceId" value={workspaceId} />
        <input type="hidden" name="projectId" value={projectId} />
        <input type="hidden" name="importId" value={importId} />
        <input type="hidden" name="version" value={version} />
        <p className="text-muted text-sm">
          Die hochgeladenen Daten werden gelöscht. Schon importierte Aufgaben
          bleiben.
        </p>
        {state && <Notice tone={state.tone}>{state.message}</Notice>}
        <Button
          type="submit"
          look="danger"
          disabled={pending}
          className="self-start text-sm"
        >
          Verwerfen
        </Button>
      </form>
    </details>
  );
}
