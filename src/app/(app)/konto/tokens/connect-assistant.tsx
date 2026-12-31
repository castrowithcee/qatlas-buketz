"use client";

import { useState } from "react";
import { Button } from "@/app/_ui/button";
import { copyText } from "@/app/_ui/copy-link";
import { Notice } from "@/app/_ui/form";

/** What an assistant needs for the MCP endpoint. It holds no token. */
export function ConnectAssistant({ origin }: { origin: string }) {
  const [result, setResult] = useState<Awaited<
    ReturnType<typeof copyText>
  > | null>(null);
  const address = `${origin}/mcp`;
  const command = `claude mcp add --transport http qatlas-one ${address} --header "Authorization: Bearer <Token>"`;
  const entries = [
    ["Adresse", address, "Adresse kopieren", "Adresse kopiert."],
    ["Befehl für Claude Code", command, "Befehl kopieren", "Befehl kopiert."],
  ] as const;
  return (
    <section className="flex flex-col items-start gap-2">
      <h2 className="text-base font-semibold">Assistenten verbinden</h2>
      <p className="text-muted text-sm">
        Ein Assistent wie Claude arbeitet über MCP in Qatlas One. Ersetze im
        Befehl
        {" <Token> "}durch eines deiner Tokens.
      </p>
      {entries.map(([name, value, button, done]) => (
        <div key={name} className="flex max-w-full flex-col items-start gap-2">
          <h3 className="text-sm font-semibold">{name}</h3>
          <code className="block max-w-full text-sm break-all select-all">
            {value}
          </code>
          <Button
            icon="copy"
            className="noscript:hidden"
            onClick={async () => setResult(await copyText(value, done))}
          >
            {button}
          </Button>
        </div>
      ))}
      {result && <Notice tone={result.tone}>{result.text}</Notice>}
    </section>
  );
}
