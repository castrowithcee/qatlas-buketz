"use client";

import { useActionState, useState } from "react";
import type { ScopeOption } from "@/lib/tokens";
import { Button } from "@/app/_ui/button";
import { Check } from "@/app/_ui/choice";
import { useDraft } from "@/app/_ui/draft";
import { Field, Notice, SubmitButton } from "@/app/_ui/form";
import { SecretOnce } from "@/app/_ui/secret-once";
import { Disclosure } from "@/app/_ui/section";
import { Sheet } from "@/app/_ui/sheet";
import { Named } from "@/app/_ui/symbol";
import type { TokenLimits } from "@/lib/rate-limit/values";
import { Avatar } from "@/app/_ui/actor";
import { actorLabel } from "@/lib/tasks/actor-label";
import { normalizeTokenName, TOKEN_NAME_MAX_LENGTH } from "@/lib/tokens/name";
import { createTokenAction } from "./actions";

const archivedText = ({ archived }: { archived: boolean }) =>
  archived ? " (archiviert)" : "";

const LIMIT_FIELDS = [
  ["requests", "Anfragen je Minute"],
  ["changes", "Geänderte Objekte je Minute"],
  ["concurrent", "Gleichzeitige Anfragen"],
] as const satisfies readonly (readonly [keyof TokenLimits, string])[];

/** By the names of the inputs. */
const EMPTY: Record<string, string[]> = Object.fromEntries(
  [
    "name",
    "readOnly",
    "workspace",
    "project",
    "teamspace",
    "base",
    "personal",
    "excludesPersonal",
    ...LIMIT_FIELDS.map(([name]) => name),
  ].map((name) => [name, []]),
);

type Offered = {
  /** As the history names the account. */
  accountName: string;
  workspaces: ScopeOption[];
  /** What the instance allows a token. */
  most: Record<keyof TokenLimits, number>;
};

/** The main action of the page. */
export function NewTokenButton(offered: Offered) {
  const [open, setOpen] = useState(false);
  const close = () => setOpen(false);
  return (
    <span className="noscript:hidden">
      <Button look="primary" icon="plus" compact onClick={() => setOpen(true)}>
        Token
      </Button>
      {open && (
        <Sheet title="Token anlegen" footer={null} onClose={close}>
          <CreateTokenForm {...offered} onDone={close} />
        </Sheet>
      )}
    </span>
  );
}

export function CreateTokenForm({
  accountName,
  workspaces,
  most,
  onDone,
}: Offered & { onDone: () => void }) {
  const [state, action, pending] = useActionState(createTokenAction, null);
  // Whoever corrects one input after a refusal must not lose the restrictions without noticing.
  const { shown, form } = useDraft(EMPTY, {
    answer: state,
    unsaved: state?.entered && { ...EMPTY, ...state.entered },
    fields: (values) => values,
  });
  const [typed, setTyped] = useState("");
  const shownAs = actorLabel({
    type: "agent",
    tokenName: normalizeTokenName(typed) ?? "…",
    account: { name: accountName },
  });
  const chosen = (name: string, value: string) => ({
    name,
    value,
    defaultChecked: shown[name]!.includes(value),
  });
  if (state?.token) {
    // Only here, in the response to the creating request: the server keeps no copy, and it goes with the sheet.
    return (
      <>
        <SecretOnce
          secret={state.token}
          copy="Token kopieren"
          testId="new-token"
          autoFocus
        >
          {state.message}
        </SecretOnce>
        <Button look="primary" onClick={onDone}>
          Fertig
        </Button>
      </>
    );
  }
  return (
    <form {...form} action={action} className="flex flex-col gap-4">
      <Field
        label="Name"
        name="name"
        defaultValue={shown.name![0]}
        placeholder="Zum Beispiel Nachtlauf"
        autoComplete="off"
        maxLength={TOKEN_NAME_MAX_LENGTH}
        onChange={(event) => setTyped(event.target.value)}
        required
      />
      <fieldset className="flex min-w-0 flex-col">
        <legend className="text-sm">Umfang</legend>
        <Check {...chosen("readOnly", "1")}>Nur lesen</Check>
        <Check {...chosen("excludesPersonal", "1")}>
          Ohne persönliche Bereiche
        </Check>
        <p className="text-muted pl-8 text-sm">
          Gilt für deinen eigenen Bereich und die, zu denen du eingeladen bist,
          samt ihren Projekten und Bases, auch für spätere. Zusammen mit der
          Auswahl eines persönlichen Bereichs, Projekts oder einer persönlichen
          Base geht das nicht.
        </p>
      </fieldset>
      {workspaces.length > 0 && (
        <fieldset className="border-line rounded-box flex min-w-0 flex-col gap-1 border p-3">
          <legend className="px-1 text-sm">Beschränken auf (optional)</legend>
          <p className="text-muted text-sm">
            Ohne Auswahl erreicht das Token alle deine Workspaces, Projekte,
            Teamspaces, Bases und persönlichen Bereiche. Wählst du einzelne
            Projekte, Teamspaces, Bases oder persönliche Bereiche, erreicht es
            in deren Workspace nur diese. Zu einem ganzen Workspace gehört auch
            dein persönlicher Bereich darin. Die Beschränkung lässt sich später
            nicht ändern.
          </p>
          {workspaces.map((workspace) => (
            <div key={workspace.id} className="flex flex-col">
              <Check {...chosen("workspace", workspace.id)}>
                <Named
                  kind="workspace"
                  id={workspace.id}
                  name={`Workspace ${workspace.name}`}
                />
              </Check>
              {workspace.projects.length +
                workspace.teamspaces.length +
                workspace.bases.length +
                workspace.personal.length >
                0 && (
                <div className="flex flex-col pl-8">
                  {workspace.projects
                    .filter((project) => !project.personal)
                    .map((project) => (
                      <Check
                        key={project.id}
                        {...chosen("project", project.id)}
                      >
                        <Named
                          kind="project"
                          id={project.id}
                          name={`Projekt ${project.name}${archivedText(project)}`}
                        />
                      </Check>
                    ))}
                  {workspace.teamspaces.map((teamspace) => (
                    <Check
                      key={teamspace.id}
                      {...chosen("teamspace", teamspace.id)}
                    >
                      <Named
                        kind="teamspace"
                        id={teamspace.id}
                        name={`Teamspace ${teamspace.name}${archivedText(teamspace)}`}
                      />
                    </Check>
                  ))}
                  {workspace.bases
                    .filter((base) => !base.personal)
                    .map((base) => (
                      <Check key={base.id} {...chosen("base", base.id)}>
                        <Named
                          kind="base"
                          id={base.id}
                          name={`Base ${base.name}${archivedText(base)}`}
                        />
                      </Check>
                    ))}
                  {workspace.personal.map((area) => (
                    <Check key={area.id} {...chosen("personal", area.id)}>
                      {area.name}
                    </Check>
                  ))}
                  {workspace.projects
                    .filter((project) => project.personal)
                    .map((project) => (
                      <Check
                        key={project.id}
                        {...chosen("project", project.id)}
                      >
                        Persönliches Projekt {project.name}
                        {project.archived && " (archiviert)"}
                      </Check>
                    ))}
                  {workspace.bases
                    .filter((base) => base.personal)
                    .map((base) => (
                      <Check key={base.id} {...chosen("base", base.id)}>
                        Persönliche Base {base.name}
                        {archivedText(base)}
                      </Check>
                    ))}
                </div>
              )}
            </div>
          ))}
        </fieldset>
      )}
      <Disclosure
        summary="Grenzen enger setzen (optional)"
        summaryClass="flex text-sm"
        reveal={LIMIT_FIELDS.some(([name]) => shown[name]!.length > 0)}
      >
        <p id="token-limits-hint" className="text-muted text-sm">
          Ohne Angabe gelten die Grenzen dieser Instanz. Auch diese Angaben
          lassen sich später nicht ändern.
        </p>
        {LIMIT_FIELDS.map(([name, label]) => (
          <Field
            key={name}
            label={`${label} (höchstens ${most[name]})`}
            name={name}
            type="number"
            min={1}
            max={most[name]}
            defaultValue={shown[name]![0]}
            aria-invalid={state?.invalid?.includes(name) || undefined}
            aria-describedby={
              state?.invalid?.includes(name)
                ? "token-error token-limits-hint"
                : "token-limits-hint"
            }
          />
        ))}
      </Disclosure>
      {state && (
        <div id="token-error">
          <Notice tone={state.tone}>{state.message}</Notice>
        </div>
      )}
      <p className="bg-raise rounded-box flex items-center gap-2 p-3 text-sm">
        <Avatar name={accountName} agent />
        <span className="min-w-0 wrap-anywhere">
          Erscheint als <b>{shownAs}</b>
        </span>
      </p>
      <div className="flex flex-wrap justify-end gap-2">
        <Button onClick={onDone}>Abbrechen</Button>
        <SubmitButton busy={pending}>Anlegen</SubmitButton>
      </div>
    </form>
  );
}
