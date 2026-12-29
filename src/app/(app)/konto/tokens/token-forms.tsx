"use client";

import { startTransition, useActionState, useState } from "react";
import type { ScopeOption, TokenScope } from "@/lib/tokens";
import {
  isReadOnlyFromBefore,
  TOKEN_AREAS,
  TOKEN_RIGHTS,
  type TokenAccess,
} from "@/lib/tokens/levels";
import { DEFAULT_TOKEN_EXPIRY } from "@/lib/tokens/expiry";
import { Button } from "@/app/_ui/button";
import { pathnameOf, useLastPages } from "@/app/_ui/app-return";
import { ConfirmSheet } from "@/app/_ui/confirm-sheet";
import { useDraft } from "@/app/_ui/draft";
import { SubmitButton } from "@/app/_ui/form";
import { SecretOnce } from "@/app/_ui/secret-once";
import type { TokenLimits } from "@/lib/rate-limit/values";
import { Avatar } from "@/app/_ui/actor";
import { actorLabel } from "@/lib/tasks/actor-label";
import {
  changeConnectionAction,
  changeTokenAction,
  createTokenAction,
  type ChangeTokenState,
} from "./actions";
import { ExpiryField, type TokenEnd } from "./expiry-field";
import {
  EMPTY,
  TokenFields,
  type Held,
  type TokenValues,
} from "./token-fields";
import { GONE, LIMIT_FIELDS } from "./words";

export type Offered = {
  accountId: string;
  /** As the history names the account. */
  accountName: string;
  workspaces: ScopeOption[];
  /** As this device remembers it, null when it does not. */
  lastWorkspaceId: string | null;
  /** What the instance allows a token. */
  most: Record<keyof TokenLimits, number>;
  /** In the time zone of the account. */
  today: string;
};

export function CreateTokenForm({
  agent,
  accountId,
  accountName,
  workspaces,
  lastWorkspaceId,
  most,
  today,
  onDone,
}: Offered & {
  agent: { id: string; name: string };
  onDone: () => void;
}) {
  const [state, action, pending] = useActionState(createTokenAction, null);
  // The workspace somebody comes from, else the one last chosen on this device. Neither value is
  // trustworthy: only an offered one counts.
  const last = useLastPages(accountId).work;
  const opened = /^\/workspaces\/([^/]+)/.exec(pathnameOf(last ?? ""))?.[1];
  const from =
    workspaces.length === 1
      ? workspaces[0]!.id
      : [opened, lastWorkspaceId].find((id) =>
          workspaces.some((workspace) => workspace.id === id),
        );
  // Whoever corrects one input after a refusal must not lose the restrictions without noticing.
  const initial: TokenValues = {
    ...EMPTY,
    expiry: [DEFAULT_TOKEN_EXPIRY as string],
    ...accessValues({
      readOnly: false,
      levels: { projects: "edit", knowledge: "edit", bases: "edit" },
      rights: { delete: true, export: false, import: false, automate: false },
    }),
    scope: workspaces.length > 0 ? ["some"] : [],
    workspace: workspaces.filter(({ id }) => id === from).map(({ id }) => id),
  };
  const { shown, form } = useDraft(initial, {
    answer: state,
    unsaved: state?.entered && { ...EMPTY, ...state.entered },
    fields: (values) => values,
  });
  const shownAs = actorLabel({
    type: "agent",
    tokenName: agent.name,
    account: { name: accountName },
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
      <input type="hidden" name="agentId" value={agent.id} />
      <TokenFields
        {...{ shown, workspaces, most }}
        refusal={state?.tone === "error" ? state : null}
        expiry={
          <ExpiryField
            value={shown.expiry![0]!}
            until={shown.until![0]}
            today={today}
            error={expiryError(state?.tone === "error" ? state : null)}
          />
        }
      />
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

const expiryError = (
  refusal: { message: string; invalid?: string[] } | null,
) => (refusal?.invalid?.includes("expiry") ? refusal.message : null);

function accessValues(access: TokenAccess): TokenValues {
  // Choosing levels for such a token starts from reading, so that nothing is widened by accident.
  const kept = isReadOnlyFromBefore(access);
  return {
    access: kept ? ["keep"] : [],
    ...Object.fromEntries(
      TOKEN_AREAS.map((area) => [
        `level.${area}`,
        [kept ? "read" : access.levels[area]],
      ]),
    ),
    ...Object.fromEntries(
      TOKEN_RIGHTS.map((right) => [
        `right.${right}`,
        access.rights[right] ? ["1"] : [],
      ]),
    ),
  };
}

/** What a token is now. */
export type TokenSettings = TokenAccess & {
  id: string;
  name: string;
  version: number;
  excludesPersonal: boolean;
  scope: TokenScope | null;
  limits: TokenLimits;
  end: TokenEnd;
};

const NO_SCOPE: TokenScope = {
  ...{ workspaces: [], projects: [], teamspaces: [], bases: [], personal: [] },
};

function valuesOf(token: TokenSettings): TokenValues {
  const { workspaces, projects, teamspaces, bases, personal } =
    token.scope ?? NO_SCOPE;
  const whole = workspaces.map(({ id }) => id);
  // A place that is chosen narrows its workspace, which must not happen to one that the token has as a whole.
  const single = (places: TokenScope["projects"]) =>
    places
      .filter(({ workspaceId }) => !whole.includes(workspaceId ?? ""))
      .map(({ id }) => id);
  return {
    version: [String(token.version)],
    name: [token.name],
    expiry: ["keep"],
    until: [],
    ...accessValues(token),
    excludesPersonal: token.excludesPersonal ? ["1"] : [],
    scope: [token.scope ? "some" : "all"],
    workspace: whole,
    project: single(projects),
    teamspace: single(teamspaces),
    base: single(bases),
    personal: single(personal),
    ...Object.fromEntries(
      LIMIT_FIELDS.map(([name]) => {
        const limit = token.limits[name];
        return [name, limit === null ? [] : [String(limit)]];
      }),
    ),
  };
}

/** What the token names and the account cannot choose any more. */
function heldOf(scope: TokenScope | null, workspaces: ScopeOption[]): Held[] {
  const of = (
    name: string,
    word: string,
    named: { id: string; name: string | null }[],
    offered: { id: string }[],
  ) =>
    named
      .filter(({ id }) => !offered.some((option) => option.id === id))
      .map((it) => ({
        ...{ name, id: it.id },
        label: it.name === null ? `${word} ${GONE}` : `${it.name} (${GONE})`,
      }));
  const { projects, teamspaces, bases, personal } = scope ?? NO_SCOPE;
  return [
    ...of("workspace", "Workspace", scope?.workspaces ?? [], workspaces),
    ...of(
      ...(["project", "Projekt", projects] as const),
      workspaces.flatMap((workspace) => workspace.projects),
    ),
    ...of(
      ...(["teamspace", "Teamspace", teamspaces] as const),
      workspaces.flatMap((workspace) => workspace.teamspaces),
    ),
    ...of(
      ...(["base", "Base", bases] as const),
      workspaces.flatMap((workspace) => workspace.bases),
    ),
    ...of(
      ...(["personal", "Persönlicher Bereich", personal] as const),
      workspaces.flatMap((workspace) => workspace.personal),
    ),
  ];
}

export function EditTokenForm({
  token,
  workspaces,
  most,
  today,
  onDone,
  onSaved,
  isConnection = false,
}: Pick<Offered, "workspaces" | "most" | "today"> & {
  /** The settings of a connection, whose name is that of the assistant. */
  isConnection?: boolean;
  token: TokenSettings;
  onDone: () => void;
  onSaved: () => void;
}) {
  const [state, action, pending] = useActionState(
    async (_previous: ChangeTokenState, data: FormData) => {
      const change = isConnection ? changeConnectionAction : changeTokenAction;
      const refused = await change(data);
      if (!refused) onSaved();
      return refused;
    },
    null,
  );
  // The answer whose question is closed.
  const [answered, setAnswered] = useState<ChangeTokenState>(null);
  const { shown, form } = useDraft(valuesOf(token), {
    answer: state,
    unsaved: state?.entered && { ...EMPTY, ...state.entered },
    fields: (values) => values,
  });
  const gains = state !== answered ? state?.gains : undefined;

  function confirm() {
    const data = new FormData(form.ref.current!);
    for (const { key } of gains!) data.append("confirmed", key);
    setAnswered(state);
    startTransition(() => action(data));
  }

  return (
    <>
      <form {...form} action={action} className="flex flex-col gap-4">
        <input type="hidden" name="tokenId" value={token.id} />
        <input type="hidden" name="version" value={shown.version![0]} />
        <TokenFields
          {...{ shown, workspaces, most }}
          held={heldOf(token.scope, workspaces)}
          stored={token.limits}
          readOnlyFromBefore={isReadOnlyFromBefore(token)}
          isConnection={isConnection}
          refusal={state && !state.gains ? state : null}
          expiry={
            !isConnection && (
              <ExpiryField
                value={shown.expiry![0]!}
                until={shown.until![0]}
                today={today}
                end={token.end}
                error={expiryError(state)}
              />
            )
          }
        />
        <div className="flex flex-wrap justify-end gap-2">
          <Button onClick={onDone}>Abbrechen</Button>
          <SubmitButton busy={pending}>Speichern</SubmitButton>
        </div>
      </form>
      {gains && (
        <ConfirmSheet
          title="Mehr Rechte geben"
          confirm="Rechte erweitern"
          onClose={() => setAnswered(state)}
          onConfirm={confirm}
        >
          <p>
            {isConnection ? "Die Verbindung" : "Das Token"} „{token.name}“ darf
            dann zusätzlich:
          </p>
          <ul className="mt-2 list-disc pl-5">
            {gains.map(({ key, text }) => (
              <li key={key}>{text}</li>
            ))}
          </ul>
        </ConfirmSheet>
      )}
    </>
  );
}
