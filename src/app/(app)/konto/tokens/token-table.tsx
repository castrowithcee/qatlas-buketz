"use client";

import { startTransition, useState } from "react";
import { Avatar } from "@/app/_ui/actor";
import { ConfirmSheet } from "@/app/_ui/confirm-sheet";
import { Notice } from "@/app/_ui/form";
import { Icon } from "@/app/_ui/icons";
import { Menu } from "@/app/_ui/menu";
import { SettingsList, SettingsRow } from "@/app/_ui/settings-list";
import { Sheet } from "@/app/_ui/sheet";
import { apiTokenAnchor } from "@/lib/auth/routes";
import {
  endConnectionAction,
  revokeTokenAction,
  type RevokeTokenState,
} from "./actions";
import { AgentMenu, type AgentRow } from "./agent-forms";
import { SetUpNotice } from "./set-up-notice";
import { AGENTS_ID } from "./words";
import { EditTokenForm, type Offered, type TokenSettings } from "./token-forms";

export type TokenRow = {
  id: string;
  name: string;
  agent: { id: string; name: string };
  prefix: string;
  /** Null: all workspaces, also later ones. */
  scope: string | null;
  rights: string;
  /** Null without limits of its own. */
  limits: string | null;
  created: string;
  used: string;
  /** When, null for one that works. */
  revoked: string | null;
  settings: TokenSettings;
};

/** Of an assistant, a token without a value. */
export type ConnectionRow = Omit<
  TokenRow,
  "name" | "prefix" | "limits" | "settings"
> & {
  /** Of the assistant. */
  name: string;
  settings: TokenSettings;
  /** Workspaces that keep its assistant out. */
  blocked?: string[];
};

export function End({ end }: { end: TokenSettings["end"] }) {
  if (!end?.isOver) {
    return <span>{end ? `Gültig bis ${end.date}` : "Unbegrenzt gültig"}</span>;
  }
  return (
    <span>
      <b className="bg-raise text-fg rounded-control px-1.5">
        Abgelaufen am {end.date}
      </b>
    </span>
  );
}

export function TokenTable({
  agents,
  tokens,
  connections = [],
  offered,
}: {
  connections?: ConnectionRow[];
  agents: AgentRow[];
  tokens: TokenRow[];
  offered: Offered | null;
}) {
  // Above the list: the row moves with its action.
  const [notice, setNotice] = useState<RevokeTokenState>(null);
  const [asked, setAsked] = useState<TokenRow | null>(null);
  const [editedId, setEditedId] = useState<string | null>(null);
  const active = tokens.filter(({ revoked }) => !revoked);
  // Its form follows the list, and goes when the token is revoked meanwhile.
  const edited = active.find(({ id }) => id === editedId);
  const revoked = tokens.filter(({ revoked }) => revoked);
  const [ending, setEnding] = useState<ConnectionRow | null>(null);
  const live = connections.filter(({ revoked }) => !revoked);
  const ended = connections.filter(({ revoked }) => revoked);
  const editedConnection = live.find(({ id }) => id === editedId);

  function end({ id }: ConnectionRow) {
    setEnding(null);
    setNotice(null);
    startTransition(async () => setNotice(await endConnectionAction(id)));
  }

  function revoke({ id }: TokenRow) {
    setAsked(null);
    setNotice(null);
    startTransition(async () => setNotice(await revokeTokenAction(id)));
  }

  const row = (token: TokenRow) => (
    <SettingsRow
      key={token.id}
      id={apiTokenAnchor(token.id)}
      icon={
        token.revoked ? (
          <Avatar name={token.agent.name} agent />
        ) : (
          <span className="pl-6">
            <Icon name="key" className="size-4" />
          </span>
        )
      }
      title={token.name}
      action={
        !token.revoked && (
          <span className="noscript:hidden">
            <Menu
              look="quiet"
              label={`Aktionen für Token ${token.name}`}
              items={[
                ...(offered ? [{ id: "edit", label: "Bearbeiten…" }] : []),
                {
                  ...{ id: "revoke", label: "Widerrufen…", danger: true },
                  separated: !!offered,
                },
              ]}
              onSelect={(id) => {
                if (id === "revoke") return setAsked(token);
                setNotice(null);
                setEditedId(token.id);
              }}
            />
          </span>
        )
      }
    >
      <span>
        {token.scope ?? (
          <b className="bg-raise text-fg rounded-control px-1.5">
            Alle Workspaces, auch künftige
          </b>
        )}
      </span>
      <span className="wrap-anywhere">{token.rights}</span>
      {token.revoked ? (
        <span>{`Agent „${token.agent.name}“`}</span>
      ) : (
        <End end={token.settings.end} />
      )}
      {token.limits && <span>{token.limits}</span>}
      <span>
        {`Zuletzt genutzt: ${token.used} · Erzeugt: ${token.created} · Beginnt mit `}
        <code>{token.prefix}</code>
      </span>
      {token.revoked && <span>{`Widerrufen ${token.revoked}`}</span>}
    </SettingsRow>
  );

  const connectionRow = (connection: ConnectionRow) => (
    <SettingsRow
      key={connection.id}
      icon={
        connection.revoked ? (
          <Avatar name={connection.agent.name} agent />
        ) : (
          <span className="pl-6">
            <Icon name="agent" className="size-4" />
          </span>
        )
      }
      title={connection.name}
      action={
        !connection.revoked && (
          <span className="noscript:hidden">
            <Menu
              look="quiet"
              label={`Aktionen für die Verbindung mit ${connection.name}`}
              items={[
                ...(offered ? [{ id: "edit", label: "Bearbeiten…" }] : []),
                {
                  ...{ id: "end", label: "Verbindung trennen…", danger: true },
                  separated: !!offered,
                },
              ]}
              onSelect={(id) => {
                if (id === "end") return setEnding(connection);
                setNotice(null);
                setEditedId(connection.id);
              }}
            />
          </span>
        )
      }
    >
      <span>
        {connection.scope ?? (
          <b className="bg-raise text-fg rounded-control px-1.5">
            Alle Workspaces, auch künftige
          </b>
        )}
      </span>
      <span className="wrap-anywhere">{connection.rights}</span>
      {connection.revoked && <span>{`Agent „${connection.agent.name}“`}</span>}
      <span>{`Zuletzt genutzt: ${connection.used} · Verbunden: ${connection.created}`}</span>
      {connection.revoked && <span>{`Getrennt ${connection.revoked}`}</span>}
    </SettingsRow>
  );

  return (
    <div className="flex flex-col gap-3">
      {notice && <Notice tone={notice.tone}>{notice.message}</Notice>}
      <h2 id={AGENTS_ID} className="text-base font-semibold">
        Deine Agents
      </h2>
      {agents.length === 0 && (
        <p className="text-muted text-sm">Noch keine Agents.</p>
      )}
      {agents.map((agent) => {
        const own = active.filter((token) => token.agent.id === agent.id);
        const connected = live.filter(({ agent: { id } }) => id === agent.id);
        const hadConnection = connections.some(
          ({ agent: { id } }) => id === agent.id,
        );
        return (
          <SettingsList key={agent.id} label={`Agent ${agent.name}`}>
            <SettingsRow
              icon={<Avatar name={agent.name} agent />}
              title={agent.name}
              action={
                <AgentMenu
                  agent={agent}
                  tokenIds={own.map(({ id }) => id)}
                  offered={offered}
                  onNotice={setNotice}
                  isConnected={connected.length > 0}
                />
              }
            >
              <span>{agent.description || "Ohne Beschreibung"}</span>
              {own.length === 0 && !hadConnection && (
                <span>Noch kein Token, er kann sich noch nicht anmelden.</span>
              )}
              {own.length > 0 &&
                own.every(({ settings }) => settings.end?.isOver) && (
                  <span>Kein gültiges Token, er kann sich nicht anmelden.</span>
                )}
            </SettingsRow>
            {connected.map(connectionRow)}
            {own.map(row)}
          </SettingsList>
        );
      })}
      {(revoked.length > 0 || ended.length > 0) && (
        <>
          <h2 className="text-base font-semibold">Widerrufen</h2>
          {revoked.length > 0 && (
            <SettingsList label="Widerrufene Tokens">
              {revoked.map(row)}
            </SettingsList>
          )}
          {ended.length > 0 && (
            <SettingsList label="Getrennte Verbindungen">
              {ended.map(connectionRow)}
            </SettingsList>
          )}
        </>
      )}
      {edited && offered && (
        <Sheet
          title={`Token „${edited.name}“ bearbeiten`}
          footer={null}
          onClose={() => setEditedId(null)}
        >
          <EditTokenForm
            token={edited.settings}
            workspaces={offered.workspaces}
            most={offered.most}
            today={offered.today}
            onDone={() => setEditedId(null)}
            onSaved={() => {
              setEditedId(null);
              setNotice({
                tone: "info",
                message:
                  "Das Token ist geändert. Das gilt ab seinem nächsten Aufruf.",
              });
            }}
          />
        </Sheet>
      )}
      {editedConnection && offered && (
        <Sheet
          title={`Verbindung mit ${editedConnection.name} bearbeiten`}
          footer={null}
          onClose={() => setEditedId(null)}
        >
          <EditTokenForm
            isConnection
            blocked={editedConnection.blocked}
            token={editedConnection.settings}
            workspaces={offered.workspaces}
            most={offered.most}
            today={offered.today}
            onDone={() => setEditedId(null)}
            onSaved={() => {
              setEditedId(null);
              setNotice({
                tone: "info",
                message:
                  "Die Verbindung ist geändert. Das gilt ab dem nächsten Aufruf.",
              });
            }}
          />
        </Sheet>
      )}
      {ending && (
        <ConfirmSheet
          title={`${ending.name} trennen?`}
          confirm="Trennen"
          onClose={() => setEnding(null)}
          onConfirm={() => end(ending)}
        >
          {ending.name} verliert sofort den Zugang. Was er geschrieben hat,
          bleibt.
        </ConfirmSheet>
      )}
      {asked && (
        <ConfirmSheet
          title="Token widerrufen"
          confirm="Jetzt widerrufen"
          onClose={() => setAsked(null)}
          onConfirm={() => revoke(asked)}
        >
          Wer „{asked.name}“ nutzt, verliert sofort den Zugang zur API. Das
          lässt sich nicht rückgängig machen.
          <SetUpNotice tokenIds={[asked.id]} />
        </ConfirmSheet>
      )}
    </div>
  );
}
