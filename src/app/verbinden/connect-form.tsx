"use client";

import { useTranslations } from "next-intl";
import { useState, type FormEvent, type ReactNode } from "react";
import type { ScopeOption } from "@/lib/tokens";
import { TOKEN_NAME_MAX_LENGTH } from "@/lib/tokens/name";
import {
  CHAT_LEVELS,
  TOKEN_AREAS,
  TOKEN_LEVELS,
  TOKEN_RIGHT_SWITCHES,
  COMMON_RIGHTS,
} from "@/lib/tokens/levels";
import { AREAS, CHAT_LEVEL_WORDS, LEVELS } from "../(app)/konto/tokens/words";
import { Button } from "../_ui/button";
import { Check, Select } from "../_ui/choice";
import { Field, Notice, SubmitButton } from "../_ui/form";
import { Named } from "../_ui/symbol";
import { approveAction, denyAction, type ConnectState } from "./actions";

const NO_ACCESS = "Kein Zugriff";
const LEVEL_OPTIONS = TOKEN_LEVELS.map((id) => ({
  id,
  name: id === "none" ? NO_ACCESS : LEVELS[id],
}));
const CHAT_OPTIONS = CHAT_LEVELS.map((id) => ({
  id,
  name: id === "none" ? NO_ACCESS : CHAT_LEVEL_WORDS[id],
}));

export function ConnectForm({
  query,
  assistant,
  workspaces,
  blocked,
  preset,
  children,
}: {
  /** Of the request of the assistant, as it came. */
  query: string;
  assistant: string;
  workspaces: ScopeOption[];
  /** Those that keep the assistant out, which cannot be chosen. */
  blocked: string[];
  /** The workspace that is ticked. */
  preset: string | undefined;
  /** What to know before saying yes. */
  children: ReactNode;
}) {
  const t = useTranslations("connections");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();

  async function send(answer: () => Promise<ConnectState>) {
    setBusy(true);
    setError(undefined);
    let state: ConnectState;
    try {
      state = await answer();
    } catch {
      // Without a session the proxy answers in place of the action, and the reload leads to the sign-in.
      return window.location.reload();
    }
    // Stays busy: the request is answered and cannot be answered again.
    if ("url" in state) return window.location.assign(state.url);
    if (state.signedOut) return window.location.reload();
    setError(state.message);
    setBusy(false);
  }

  function approve(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    void send(() => approveAction(query, form));
  }

  return (
    <form onSubmit={approve} method="post" className="flex flex-col gap-5">
      <div className="flex flex-col gap-1">
        <Field
          label={t("name")}
          name="name"
          defaultValue={assistant}
          maxLength={TOKEN_NAME_MAX_LENGTH}
          autoComplete="off"
          required
          aria-describedby="connect-name-hint"
        />
        <p id="connect-name-hint" className="text-muted text-sm">
          {t("nameHint")}
        </p>
      </div>
      <fieldset className="flex min-w-0 flex-col">
        <legend className="font-semibold">Workspaces</legend>
        {workspaces.length === 0 && (
          <p className="text-muted text-sm">Du gehörst zu keinem Workspace.</p>
        )}
        {workspaces.map((workspace) => (
          <div key={workspace.id} className="flex flex-col">
            <Check
              name="workspace"
              value={workspace.id}
              defaultChecked={workspace.id === preset}
              disabled={blocked.includes(workspace.id)}
            >
              <Named kind="workspace" id={workspace.id} name={workspace.name} />
            </Check>
            {blocked.includes(workspace.id) && (
              <p className="text-muted pl-8 text-sm">
                Dieser Workspace erlaubt {assistant} nicht.
              </p>
            )}
          </div>
        ))}
      </fieldset>
      <fieldset className="flex min-w-0 flex-col gap-2">
        <legend className="mb-2 font-semibold">Was darf {assistant}?</legend>
        {TOKEN_AREAS.map((area) => (
          <Select
            key={area}
            label={AREAS[area]}
            name={`level.${area}`}
            options={LEVEL_OPTIONS}
            defaultValue="edit"
          />
        ))}
        <div className="flex flex-col gap-1">
          <Select
            label="Chat"
            name="level.chat"
            options={CHAT_OPTIONS}
            defaultValue="none"
            aria-describedby="connect-chat-hint"
          />
          <p id="connect-chat-hint" className="text-muted text-sm">
            Die Channels der gewählten Workspaces, nie deine Direktnachrichten.
            Mit „{CHAT_LEVEL_WORDS.write}“ schreibt und reagiert {assistant}{" "}
            unter eigenem Namen.
          </p>
        </div>
        <div className="flex flex-col">
          <Check name="personal" value="1">
            Auch mein persönlicher Bereich
          </Check>
          {COMMON_RIGHTS.map((right) => (
            <Check key={right} name={`right.${right}`} value="1">
              {TOKEN_RIGHT_SWITCHES[right]}
            </Check>
          ))}
        </div>
      </fieldset>
      {children}
      {error && <Notice tone="error">{error}</Notice>}
      <div className="flex flex-wrap justify-end gap-2">
        <Button
          disabled={busy}
          onClick={() => void send(() => denyAction(query))}
        >
          Ablehnen
        </Button>
        <SubmitButton busy={busy}>Erlauben</SubmitButton>
      </div>
    </form>
  );
}
