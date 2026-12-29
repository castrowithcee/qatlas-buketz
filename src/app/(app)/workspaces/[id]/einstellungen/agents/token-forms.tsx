"use client";

import { startTransition, useActionState, useState } from "react";
import type { TokenLimits } from "@/lib/rate-limit/values";
import { TOKEN_NAME_MAX_LENGTH } from "@/lib/tokens/name";
import { Button } from "@/app/_ui/button";
import { Check, RadioRow } from "@/app/_ui/choice";
import { ConfirmSheet } from "@/app/_ui/confirm-sheet";
import { useDraft } from "@/app/_ui/draft";
import { Field, Notice, SubmitButton } from "@/app/_ui/form";
import { SecretOnce } from "@/app/_ui/secret-once";
import { DEFAULT_TOKEN_EXPIRY } from "@/lib/tokens/expiry";
import type { TokenAccess } from "@/lib/tokens/levels";
import {
  expiryError,
  ExpiryField,
  type TokenEnd,
} from "../../../../konto/tokens/expiry-field";
import {
  AccessFields,
  accessValues,
  EMPTY as SHARED_EMPTY,
  LimitFields,
  NEW_ACCESS,
  type TokenValues as Values,
} from "../../../../konto/tokens/token-fields";
import { LIMIT_FIELDS } from "../../../../konto/tokens/words";
import {
  changeTokenAction,
  createTokenAction,
  type TokenState,
} from "./actions";

export type TokenPlace = { id: string; name: string };

/** What a token is now. */
export type TokenSettings = TokenAccess & {
  id: string;
  name: string;
  version: number;
  followsAgent: boolean;
  places: TokenPlace[];
  limits: TokenLimits;
  end: TokenEnd;
};

type Shared = {
  workspaceId: string;
  agentId: string;
  /** The places in which the agent has a role. */
  places: TokenPlace[];
  most: Record<keyof TokenLimits, number>;
  /** In the time zone of the account. */
  today: string;
  onDone: () => void;
};

const EMPTY: Values = { ...SHARED_EMPTY, place: [] };

function Fields({
  shown,
  places,
  most,
  stored,
  today,
  end,
  refusal,
}: {
  shown: Values;
  places: TokenPlace[];
  most: Shared["most"];
  stored?: TokenLimits;
  today: string;
  /** Of a token that exists. */
  end?: TokenEnd;
  refusal: { message: string; invalid?: string[] } | null;
}) {
  const chosen = (name: string, value: string) => ({
    name,
    value,
    defaultChecked: shown[name]!.includes(value),
  });
  const scopeRefused = refusal?.invalid?.includes("scope");
  const levelsRefused = refusal?.invalid?.includes("levels");
  return (
    <>
      <Field
        label="Wo läuft er?"
        name="name"
        defaultValue={shown.name![0]}
        placeholder="Zum Beispiel Server"
        autoComplete="off"
        maxLength={TOKEN_NAME_MAX_LENGTH}
        required
      />
      <ExpiryField
        value={shown.expiry![0]!}
        until={shown.until![0]}
        {...{ today, end }}
        error={expiryError(refusal)}
      />
      <AccessFields {...{ shown, refusal }} workspaceAgent />
      <fieldset className="group/scope border-line rounded-box flex min-w-0 flex-col gap-1 border p-3">
        <legend className="px-1 text-sm">Gilt für</legend>
        <RadioRow
          {...chosen("scope", "all")}
          label="Alle Orte des Agent, auch künftige"
          detail="Soweit du dort dasselbe darfst wie er."
        />
        <RadioRow
          {...chosen("scope", "some")}
          label="Einzelne Orte"
          detail="Nur was du hier ankreuzt."
        />
        <div className="flex flex-col group-has-[input[value=all]:checked]/scope:hidden">
          {places.length === 0 ? (
            <p className="text-muted text-sm">
              Er hat noch an keinem Ort eine Rolle.
            </p>
          ) : (
            places.map(({ id, name }) => (
              <Check key={id} {...chosen("place", id)}>
                {name}
              </Check>
            ))
          )}
        </div>
        {scopeRefused && <Notice tone="error">{refusal!.message}</Notice>}
      </fieldset>
      <LimitFields {...{ shown, most, stored, refusal }} />
      {refusal && !scopeRefused && !levelsRefused && !expiryError(refusal) && (
        <div id="token-error">
          <Notice tone="error">{refusal.message}</Notice>
        </div>
      )}
    </>
  );
}

function Hidden({ workspaceId, agentId }: Shared) {
  return (
    <>
      <input type="hidden" name="workspaceId" value={workspaceId} />
      <input type="hidden" name="agentId" value={agentId} />
    </>
  );
}

export function CreateAgentTokenForm(props: Shared) {
  const { places, most, today, onDone } = props;
  const [state, action, pending] = useActionState(createTokenAction, null);
  const { shown, form } = useDraft(
    {
      ...EMPTY,
      expiry: [DEFAULT_TOKEN_EXPIRY as string],
      ...accessValues(NEW_ACCESS),
      scope: ["all"],
    },
    {
      answer: state,
      unsaved:
        state && state.token === undefined
          ? { ...EMPTY, ...state.entered }
          : undefined,
      fields: (values) => values,
    },
  );
  if (state?.token !== undefined) {
    // Only here, in the response to the creating request.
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
      <Hidden {...props} />
      <Fields {...{ shown, places, most, today }} refusal={state} />
      <div className="flex flex-wrap justify-end gap-2">
        <Button onClick={onDone}>Abbrechen</Button>
        <SubmitButton busy={pending}>Anlegen</SubmitButton>
      </div>
    </form>
  );
}

function valuesOf(token: TokenSettings): Values {
  return {
    ...EMPTY,
    name: [token.name],
    expiry: ["keep"],
    ...accessValues(token),
    scope: [token.followsAgent ? "all" : "some"],
    place: token.places.map(({ id }) => id),
    ...Object.fromEntries(
      LIMIT_FIELDS.map(([name]) => {
        const limit = token.limits[name];
        return [name, limit === null ? [] : [String(limit)]];
      }),
    ),
  };
}

export function EditAgentTokenForm(
  props: Shared & { token: TokenSettings; onSaved: () => void },
) {
  const { token, places, most, today, onDone, onSaved } = props;
  const [state, action, pending] = useActionState(
    async (_previous: TokenState, data: FormData) => {
      const refused = await changeTokenAction(data);
      if (!refused) onSaved();
      return refused;
    },
    null,
  );
  // The answer whose question is closed.
  const [answered, setAnswered] = useState<TokenState>(null);
  const refused = state && state.token === undefined ? state : null;
  const { shown, form } = useDraft(valuesOf(token), {
    answer: state,
    unsaved: refused ? { ...EMPTY, ...refused.entered } : undefined,
    fields: (values) => values,
  });
  const gains = state !== answered ? refused?.gains : undefined;
  // Those that the token names and the agent has no role in stay until they are unticked.
  const offered = [
    ...places,
    ...token.places.filter(({ id }) => !places.some((p) => p.id === id)),
  ];

  function confirm() {
    const data = new FormData(form.ref.current!);
    for (const { key } of gains!) data.append("confirmed", key);
    setAnswered(state);
    startTransition(() => action(data));
  }

  return (
    <>
      <form {...form} action={action} className="flex flex-col gap-4">
        <Hidden {...props} />
        <input type="hidden" name="tokenId" value={token.id} />
        <input type="hidden" name="version" value={token.version} />
        <Fields
          {...{ shown, most, today }}
          end={token.end}
          places={offered}
          stored={token.limits}
          refusal={refused && !refused.gains ? refused : null}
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
          <p>Das Token „{token.name}“ darf dann zusätzlich:</p>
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
