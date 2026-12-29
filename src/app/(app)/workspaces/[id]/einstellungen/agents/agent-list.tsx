"use client";

import { startTransition, useActionState, useState } from "react";
import {
  AGENT_DESCRIPTION_MAX_LENGTH,
  AGENT_NAME_MAX_LENGTH,
} from "@/lib/agents/text";
import type { TokenLimits } from "@/lib/rate-limit/values";
import { Avatar } from "@/app/_ui/actor";
import { Button } from "@/app/_ui/button";
import { Select } from "@/app/_ui/choice";
import { ConfirmSheet } from "@/app/_ui/confirm-sheet";
import { useDraft } from "@/app/_ui/draft";
import { Field, Notice, SubmitButton } from "@/app/_ui/form";
import { Icon, type IconName } from "@/app/_ui/icons";
import { InstructionsField } from "@/app/_ui/instructions/field";
import type { InstructionsView } from "@/app/_ui/instructions/view";
import { Menu } from "@/app/_ui/menu";
import { SettingsList, SettingsRow } from "@/app/_ui/settings-list";
import { Sheet } from "@/app/_ui/sheet";
import {
  deleteAgentAction,
  revokeTokenAction,
  saveAgentAction,
  type Notice as NoticeState,
  type SaveState,
} from "./actions";
import {
  CreateAgentTokenForm,
  EditAgentTokenForm,
  type TokenPlace,
  type TokenSettings,
} from "./token-forms";
import { End } from "../../../../konto/tokens/token-table";

export type Person = { id: string; name: string };

export type TokenRow = {
  settings: TokenSettings;
  prefix: string;
  rights: string;
  scope: string;
  issuedBy: string | null;
  unreachedPlaces: number;
  used: string;
  /** When, null for one that works. */
  revoked: string | null;
};

export type AgentRow = {
  id: string;
  name: string;
  description: string;
  responsible: Person | null;
  places: (TokenPlace & { icon: IconName; role: string | null })[];
  hiddenPlaces: number;
  instructions: InstructionsView | null;
  tokens: TokenRow[];
};

type Shared = {
  workspaceId: string;
  /** The acting account, the first choice for who is responsible. */
  account: Person;
};

export function NewWorkspaceAgentButton(props: Shared) {
  const [open, setOpen] = useState(false);
  const close = () => setOpen(false);
  return (
    <span className="noscript:hidden">
      <Button look="primary" icon="plus" compact onClick={() => setOpen(true)}>
        Agent
      </Button>
      {open && (
        <Sheet title="Agent anlegen" footer={null} onClose={close}>
          <AgentForm {...props} onDone={close} />
        </Sheet>
      )}
    </span>
  );
}

function AgentForm({
  workspaceId,
  account,
  agent,
  onDone,
}: Shared & { agent?: AgentRow; onDone: () => void }) {
  const [state, action, pending] = useActionState(
    async (_previous: SaveState, data: FormData) => {
      const refused = await saveAgentAction(data);
      if (!refused) onDone();
      return refused;
    },
    null,
  );
  const { shown, form } = useDraft(
    {
      name: [agent?.name ?? ""],
      description: [agent?.description ?? ""],
      // Nobody is chosen for an agent that lost the responsible person.
      responsibleId: [agent ? (agent.responsible?.id ?? "") : account.id],
    } as Record<string, string[]>,
    { answer: state, unsaved: state?.entered, fields: (values) => values },
  );
  return (
    <form {...form} action={action} className="flex flex-col gap-4">
      <input type="hidden" name="workspaceId" value={workspaceId} />
      {agent && <input type="hidden" name="agentId" value={agent.id} />}
      <Field
        label="Name"
        name="name"
        defaultValue={shown.name![0]}
        placeholder="Zum Beispiel Martina"
        autoComplete="off"
        maxLength={AGENT_NAME_MAX_LENGTH}
        required
      />
      <Field
        label="Rolle"
        name="description"
        defaultValue={shown.description![0]}
        placeholder="Wofür ist er da?"
        autoComplete="off"
        maxLength={AGENT_DESCRIPTION_MAX_LENGTH}
      />
      <Select
        label="Verantwortlich"
        name="responsibleId"
        options={
          agent && !agent.responsible ? [{ id: "", name: "Niemand" }] : []
        }
        people={{
          scope: { kind: "agent_responsible", workspaceId },
          known: agent?.responsible ? [agent.responsible, account] : [account],
        }}
        defaultValue={shown.responsibleId![0]}
      />
      {state && <Notice tone="error">{state.message}</Notice>}
      <div className="flex flex-wrap justify-end gap-2">
        <Button onClick={onDone}>Abbrechen</Button>
        <SubmitButton busy={pending}>
          {agent ? "Speichern" : "Anlegen"}
        </SubmitButton>
      </div>
    </form>
  );
}

type Open =
  | { kind: "edit" | "instructions" | "token" | "delete" }
  | { kind: "editToken" | "revoke"; tokenId: string };

function Agent({
  agent,
  most,
  today,
  onNotice,
  ...shared
}: Shared & {
  agent: AgentRow;
  most: Record<keyof TokenLimits, number>;
  /** In the time zone of the account. */
  today: string;
  onNotice: (notice: NoticeState | null) => void;
}) {
  const { workspaceId } = shared;
  const [open, setOpen] = useState<Open | null>(null);
  const close = () => setOpen(null);
  const active = agent.tokens.filter(({ revoked }) => !revoked);
  const asked =
    open && "tokenId" in open
      ? active.find(({ settings }) => settings.id === open.tokenId)
      : undefined;

  function run(act: () => Promise<NoticeState>) {
    close();
    onNotice(null);
    startTransition(async () => onNotice(await act()));
  }

  const tokenProps = {
    workspaceId,
    agentId: agent.id,
    places: agent.places,
    most,
    today,
    onDone: close,
  };
  return (
    <SettingsList label={`Agent ${agent.name}`}>
      <SettingsRow
        icon={<Avatar name={agent.name} agent />}
        title={agent.name}
        action={
          <span className="noscript:hidden">
            <Menu
              look="quiet"
              label={`Aktionen für ${agent.name}`}
              items={[
                { id: "edit", label: "Bearbeiten…" },
                ...(agent.instructions
                  ? [{ id: "instructions", label: "Anweisungen…" }]
                  : []),
                { id: "token", label: "Token anlegen…" },
                {
                  id: "delete",
                  label: "Löschen…",
                  separated: true,
                  danger: true,
                },
              ]}
              onSelect={(kind) =>
                setOpen({
                  kind: kind as "edit" | "instructions" | "token" | "delete",
                })
              }
            />
          </span>
        }
      >
        <span>{agent.description || "Ohne Beschreibung"}</span>
        {agent.responsible && (
          <span>Verantwortlich: {agent.responsible.name}</span>
        )}
      </SettingsRow>
      {!agent.responsible && (
        <li className="flex flex-wrap items-center gap-2 py-2">
          <Notice tone="error">Niemand ist verantwortlich.</Notice>
          <Button onClick={() => setOpen({ kind: "edit" })}>
            Verantwortliche Person wählen
          </Button>
        </li>
      )}
      {agent.places.map((place) => (
        <SettingsRow
          key={place.id}
          icon={
            <span className="pl-6">
              <Icon name={place.icon} className="size-4" />
            </span>
          }
          title={place.name}
        >
          <span>{place.role ?? "Ohne Rolle"}</span>
        </SettingsRow>
      ))}
      {agent.hiddenPlaces > 0 && (
        <li className="text-muted py-2 text-[0.8125rem]">
          Dazu {agent.hiddenPlaces} {agent.hiddenPlaces === 1 ? "Ort" : "Orte"},
          die du nicht siehst.
        </li>
      )}
      {agent.tokens.length === 0 && (
        <li className="text-muted py-2 text-[0.8125rem]">
          Noch kein Token, er kann sich noch nicht anmelden.
        </li>
      )}
      {agent.tokens.map((token) => (
        <SettingsRow
          key={token.settings.id}
          icon={
            <span className="pl-6">
              <Icon name="key" className="size-4" />
            </span>
          }
          title={token.settings.name}
          action={
            !token.revoked && (
              <span className="noscript:hidden">
                <Menu
                  look="quiet"
                  label={`Aktionen für Token ${token.settings.name}`}
                  items={[
                    { id: "editToken", label: "Bearbeiten…" },
                    {
                      id: "revoke",
                      label: "Widerrufen…",
                      separated: true,
                      danger: true,
                    },
                  ]}
                  onSelect={(kind) =>
                    setOpen({
                      kind: kind as "editToken" | "revoke",
                      tokenId: token.settings.id,
                    })
                  }
                />
              </span>
            )
          }
        >
          <span>{`${token.scope} · ${token.rights}`}</span>
          {!token.revoked && token.unreachedPlaces > 0 && (
            <span>
              Erreicht {token.unreachedPlaces}{" "}
              {token.unreachedPlaces === 1 ? "Ort" : "Orte"} des Agent nicht.
            </span>
          )}
          <span>
            {`Zuletzt genutzt: ${token.used}${token.issuedBy ? ` · Erstellt von ${token.issuedBy}` : ""} · Beginnt mit `}
            <code>{token.prefix}</code>
          </span>
          {token.revoked ? (
            <span>{`Widerrufen ${token.revoked}`}</span>
          ) : (
            <End end={token.settings.end} />
          )}
        </SettingsRow>
      ))}
      {open?.kind === "edit" && (
        <Sheet title="Agent bearbeiten" footer={null} onClose={close}>
          <AgentForm {...shared} agent={agent} onDone={close} />
        </Sheet>
      )}
      {open?.kind === "instructions" && agent.instructions && (
        <Sheet
          title={`Anweisungen für „${agent.name}“`}
          footer={null}
          onClose={close}
        >
          <InstructionsField
            view={agent.instructions}
            placeholder="Wie soll er arbeiten?"
          />
        </Sheet>
      )}
      {open?.kind === "token" && (
        <Sheet
          title={`Token für „${agent.name}“`}
          footer={null}
          onClose={close}
        >
          <CreateAgentTokenForm {...tokenProps} />
        </Sheet>
      )}
      {open?.kind === "editToken" && asked && (
        <Sheet
          title={`Token „${asked.settings.name}“ bearbeiten`}
          footer={null}
          onClose={close}
        >
          <EditAgentTokenForm
            {...tokenProps}
            token={asked.settings}
            onSaved={() => {
              close();
              onNotice({
                tone: "info",
                message:
                  "Das Token ist geändert. Das gilt ab seinem nächsten Aufruf.",
              });
            }}
          />
        </Sheet>
      )}
      {open?.kind === "revoke" && asked && (
        <ConfirmSheet
          title="Token widerrufen"
          confirm="Jetzt widerrufen"
          onClose={close}
          onConfirm={() =>
            run(() =>
              revokeTokenAction(workspaceId, agent.id, asked.settings.id),
            )
          }
        >
          Wer „{asked.settings.name}“ nutzt, verliert sofort den Zugang zur API.
          Das lässt sich nicht rückgängig machen.
        </ConfirmSheet>
      )}
      {open?.kind === "delete" && (
        <ConfirmSheet
          title="Agent löschen"
          confirm="Jetzt löschen"
          onClose={close}
          onConfirm={() => run(() => deleteAgentAction(workspaceId, agent.id))}
        >
          „{agent.name}“ verliert seine Rollen und Aufgaben, seine Tokens werden
          widerrufen. Vergangene Einträge behalten seinen Namen. Das lässt sich
          nicht rückgängig machen.
        </ConfirmSheet>
      )}
    </SettingsList>
  );
}

export function WorkspaceAgentList({
  agents,
  most,
  today,
  ...shared
}: Shared & {
  agents: AgentRow[];
  most: Record<keyof TokenLimits, number>;
  /** In the time zone of the account. */
  today: string;
}) {
  // Above the list: what was deleted takes its row with it.
  const [notice, setNotice] = useState<NoticeState | null>(null);
  return (
    <section className="flex flex-col gap-3">
      <h2 className="text-base font-semibold">Agents des Workspace</h2>
      {notice && <Notice tone={notice.tone}>{notice.message}</Notice>}
      {agents.length === 0 && (
        <p className="text-muted text-sm">Noch keine Agents.</p>
      )}
      {agents.map((agent) => (
        <Agent
          key={agent.id}
          {...shared}
          {...{ agent, most, today }}
          onNotice={setNotice}
        />
      ))}
    </section>
  );
}
