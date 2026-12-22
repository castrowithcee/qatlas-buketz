"use client";

import { useActionState } from "react";
import type { ScopeOption } from "@/lib/tokens";
import { Button } from "../../_ui/button";
import { Check } from "../../_ui/choice";
import { Field, Notice, SubmitButton } from "../../_ui/form";
import { createTokenAction, revokeTokenAction } from "./actions";

export function CreateTokenForm({ workspaces }: { workspaces: ScopeOption[] }) {
  const [state, action, pending] = useActionState(createTokenAction, null);
  return (
    <form action={action} className="flex flex-col gap-4">
      <Field
        label="Name (wofür das Token dient)"
        name="name"
        autoComplete="off"
        maxLength={60}
        required
      />
      <Check name="readOnly" value="1">
        Nur lesen
      </Check>
      {workspaces.length > 0 && (
        <fieldset className="border-line rounded-box flex min-w-0 flex-col gap-1 border p-3">
          <legend className="px-1 text-sm">Beschränken auf (optional)</legend>
          <p className="text-muted text-sm">
            Ohne Auswahl erreicht das Token alle deine Workspaces und Projekte.
            Wählst du einzelne Projekte, erreicht es in deren Workspace nur
            diese. Die Beschränkung lässt sich später nicht ändern.
          </p>
          {workspaces.map((workspace) => (
            <div key={workspace.id} className="flex flex-col">
              <Check name="workspace" value={workspace.id}>
                Workspace {workspace.name}
              </Check>
              {workspace.projects.length > 0 && (
                <div className="flex flex-col pl-8">
                  {workspace.projects.map((project) => (
                    <Check key={project.id} name="project" value={project.id}>
                      Projekt {project.name}
                      {project.archived && " (archiviert)"}
                    </Check>
                  ))}
                </div>
              )}
            </div>
          ))}
        </fieldset>
      )}
      {state && <Notice tone={state.tone}>{state.message}</Notice>}
      {state?.token && (
        // Only here, in the response to the creating request: the server keeps no copy.
        <code
          data-testid="new-token"
          className="border-line rounded-box block border p-3 text-sm break-all select-all"
        >
          {state.token}
        </code>
      )}
      <SubmitButton busy={pending}>Token erzeugen</SubmitButton>
    </form>
  );
}

export function RevokeTokenForm({ tokenId }: { tokenId: string }) {
  const [state, action, pending] = useActionState(revokeTokenAction, null);
  return (
    <form action={action} className="flex flex-col items-end gap-1">
      <input type="hidden" name="tokenId" value={tokenId} />
      <Button type="submit" disabled={pending} className="text-sm">
        Widerrufen
      </Button>
      {state && <Notice tone={state.tone}>{state.message}</Notice>}
    </form>
  );
}
