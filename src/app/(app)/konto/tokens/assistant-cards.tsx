"use client";

import { startTransition, useId, useState } from "react";
import { Button, buttonClass } from "@/app/_ui/button";
import { ConfirmSheet } from "@/app/_ui/confirm-sheet";
import { copyText } from "@/app/_ui/copy-link";
import { Notice } from "@/app/_ui/form";
import { Sheet } from "@/app/_ui/sheet";
import {
  connectLink,
  PROVIDERS,
  type Provider,
} from "@/lib/assistants/catalog";
import type { Reach } from "@/lib/assistants/reachable";
import { endConnectionAction, type RevokeTokenState } from "./actions";
import { CONNECTIONS_ID } from "./words";

export type CardProvider = {
  key: string;
  /** Those of the account that work, of this provider. */
  connectionIds: string[];
  /** When one of them was last used, "nie" for none. */
  used: string;
  /** In the workspace one is in. */
  blockedHere: boolean;
  /** Whether any workspace lets it in. */
  offered: boolean;
};

/** Connecting Claude and ChatGPT, and what is connected. */
export function AssistantCards({
  address,
  reach,
  providers,
}: {
  /** Of the MCP endpoint. */
  address: string;
  reach: Reach;
  providers: CardProvider[];
}) {
  const id = useId();
  const [asked, setAsked] = useState<Provider | null>(null);
  const [ending, setEnding] = useState<{ name: string; id: string } | null>(
    null,
  );
  const [notice, setNotice] = useState<RevokeTokenState>(null);

  function end(connectionId: string) {
    setEnding(null);
    setNotice(null);
    startTransition(async () =>
      setNotice(await endConnectionAction(connectionId)),
    );
  }

  return (
    <section aria-labelledby={id} className="flex flex-col gap-3">
      <h2 id={id} className="text-base font-semibold">
        Assistent verbinden
      </h2>
      <p className="text-muted text-sm">
        Du arbeitest weiter in Claude oder ChatGPT, mit deinem Abo dort. Der
        Assistent liest und bearbeitet Qatlas One in deinem Namen.
      </p>
      {notice && <Notice tone={notice.tone}>{notice.message}</Notice>}
      <ul className="grid gap-2.5 md:grid-cols-2">
        {providers.map((card) => {
          const provider = PROVIDERS.find(({ key }) => key === card.key)!;
          const { name } = provider;
          const count = card.connectionIds.length;
          return (
            <li
              key={card.key}
              className="border-line rounded-box flex min-w-0 flex-col items-start gap-2 border p-4 text-sm"
            >
              <h3 className="text-base font-semibold">{name}</h3>
              {count === 1 && (
                <p className="text-muted">
                  Verbunden, zuletzt genutzt: {card.used}
                </p>
              )}
              {count > 1 && (
                <p className="text-muted">
                  {count} Verbindungen, zuletzt genutzt: {card.used}. Einzeln
                  trennen kannst du sie in der{" "}
                  <a href={`#${CONNECTIONS_ID}`} className="underline">
                    Liste darunter
                  </a>
                  .
                </p>
              )}
              {card.blockedHere ? (
                <p className="text-muted">In diesem Workspace nicht erlaubt.</p>
              ) : (
                count === 0 && <p className="text-muted">{provider.pitch}</p>
              )}
              <div className="flex flex-wrap gap-2">
                {card.offered && (
                  <Button
                    look={count === 0 ? "primary" : "secondary"}
                    onClick={() => setAsked(provider)}
                  >
                    Mit {name} verbinden
                  </Button>
                )}
                {count === 1 && (
                  <Button
                    onClick={() =>
                      setEnding({ name, id: card.connectionIds[0]! })
                    }
                  >
                    Verbindung trennen
                    <span className="sr-only">: {name}</span>
                  </Button>
                )}
              </div>
            </li>
          );
        })}
      </ul>
      {asked && (
        <ConnectSheet
          provider={asked}
          address={address}
          reach={reach}
          onClose={() => setAsked(null)}
        />
      )}
      {ending && (
        <ConfirmSheet
          title={`${ending.name} trennen?`}
          confirm="Trennen"
          onClose={() => setEnding(null)}
          onConfirm={() => end(ending.id)}
        >
          {ending.name} verliert sofort den Zugang. Was er geschrieben hat,
          bleibt.
        </ConfirmSheet>
      )}
    </section>
  );
}

function ConnectSheet({
  provider,
  address,
  reach,
  onClose,
}: {
  provider: Provider;
  address: string;
  reach: Reach;
  onClose: () => void;
}) {
  const [result, setResult] = useState<Awaited<
    ReturnType<typeof copyText>
  > | null>(null);
  const { name, connector, note } = provider;
  const command = provider.command?.(address);
  const copy = (value: string, done: string, label: string) => (
    <div className="flex flex-col items-start gap-2">
      <code className="bg-raise rounded-control block max-w-full p-2 text-sm break-all select-all">
        {value}
      </code>
      <Button
        icon="copy"
        onClick={async () => setResult(await copyText(value, done))}
      >
        {label}
      </Button>
    </div>
  );
  const open = reach.status !== "no";
  return (
    <Sheet
      title={`Mit ${name} verbinden`}
      onClose={onClose}
      footer={
        <>
          <Button onClick={onClose}>{open ? "Abbrechen" : "Schließen"}</Button>
          {open && (
            <a
              href={connectLink(provider, address)}
              target="_blank"
              rel="noreferrer"
              className={buttonClass("primary")}
            >
              {name} öffnen
            </a>
          )}
        </>
      }
    >
      <div className="flex flex-col gap-4 text-sm">
        {reach.status === "no" ? (
          <Notice tone="error">
            {name} kann diese Instanz nicht erreichen. {reach.reason} Sie
            braucht eine Adresse mit HTTPS auf Port 443, die aus dem Internet
            erreichbar ist.
          </Notice>
        ) : (
          <>
            {reach.status === "doubtful" && (
              <Notice tone="error">
                Von hier aus führt die Adresse dieser Instanz nur in ein
                privates Netz. Ist sie aus dem Internet nicht erreichbar, klappt
                die Verbindung mit {name} nicht.
              </Notice>
            )}
            <ol className="flex list-decimal flex-col gap-3 pl-5">
              {provider.steps.map((step) => (
                <li key={step.text}>
                  {step.text}
                  {step.address && (
                    <div className="mt-2">
                      {copy(address, "Adresse kopiert.", "Adresse kopieren")}
                    </div>
                  )}
                </li>
              ))}
            </ol>
            {connector && (
              <p className="text-muted">
                In Claude Team und Enterprise fügt zuerst ein Owner die
                Verbindung hinzu,{" "}
                <a
                  href={connectLink(provider, address, true)}
                  target="_blank"
                  rel="noreferrer"
                  className="underline"
                >
                  in der Verwaltung von Claude
                </a>
                . Danach meldet sich jedes Mitglied selbst mit „Verbinden“ an.
              </p>
            )}
            {note && <p className="text-muted">{note}</p>}
          </>
        )}
        {command && (
          <div className="flex flex-col gap-2">
            <h3 className="font-semibold">Claude Code</h3>
            <p className="text-muted">
              Führe diesen Befehl aus, dann in Claude Code <code>/mcp</code> und
              anmelden.
            </p>
            {copy(command, "Befehl kopiert.", "Befehl kopieren")}
          </div>
        )}
        {result && <Notice tone={result.tone}>{result.text}</Notice>}
      </div>
    </Sheet>
  );
}
