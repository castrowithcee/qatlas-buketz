"use client";

import { useActionState, type ReactNode } from "react";
import type { ScopeOption } from "@/lib/tokens";
import { Field, Notice, SubmitButton } from "../../_ui/form";
import { createTokenAction, revokeTokenAction } from "./actions";

function Checkbox({
  name,
  value,
  children,
}: {
  name: string;
  value?: string;
  children: ReactNode;
}) {
  return (
    <label className="flex min-h-11 items-center gap-3 text-sm">
      <input
        type="checkbox"
        name={name}
        value={value}
        // The label is the touch target, not the box itself.
        className="size-5 min-h-0! min-w-0! shrink-0"
      />
      <span className="min-w-0 break-words">{children}</span>
    </label>
  );
}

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
      <Checkbox name="readOnly" value="1">
        Nur lesen
      </Checkbox>
      {workspaces.length > 0 && (
        <fieldset className="border-line flex min-w-0 flex-col gap-1 rounded-md border p-3">
          <legend className="px-1 text-sm">Beschränken auf (optional)</legend>
          <p className="text-muted text-sm">
            Ohne Auswahl erreicht das Token alle deine Workspaces und Projekte.
            Wählst du einzelne Projekte, erreicht es in deren Workspace nur
            diese. Die Beschränkung lässt sich später nicht ändern.
          </p>
          {workspaces.map((workspace) => (
            <div key={workspace.id} className="flex flex-col">
              <Checkbox name="workspace" value={workspace.id}>
                Workspace {workspace.name}
              </Checkbox>
              {workspace.projects.length > 0 && (
                <div className="flex flex-col pl-8">
                  {workspace.projects.map((project) => (
                    <Checkbox
                      key={project.id}
                      name="project"
                      value={project.id}
                    >
                      Projekt {project.name}
                      {project.archived && " (archiviert)"}
                    </Checkbox>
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
          className="border-line block rounded-md border p-3 text-sm break-all select-all"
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
      <button
        type="submit"
        disabled={pending}
        className="border-line rounded-md border px-3 py-1.5 text-sm disabled:opacity-60"
      >
        Widerrufen
      </button>
      {state && <Notice tone={state.tone}>{state.message}</Notice>}
    </form>
  );
}
