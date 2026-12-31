"use client";

import { useId, useState } from "react";
import { NO_ANSWER } from "@/app/(app)/workspaces/[id]/projekte/[projectId]/aufgaben/detail/use-send";
import {
  refusedKeys,
  type KeysAnswer,
} from "@/app/_ui/bot-protection/keys-text";
import { RadioRow } from "@/app/_ui/choice";
import { Notice } from "@/app/_ui/form";
import type { BotProtection } from "@/lib/bot-protection/challenge";

/** What protects the apps of the workspace that do not choose for themselves. Saved at once. */
export function ProtectionChoice({
  protection,
  hasKeys,
  version,
  choose,
}: {
  protection: BotProtection;
  hasKeys: boolean;
  version: number;
  choose: (protection: BotProtection, version: number) => Promise<KeysAnswer>;
}) {
  const id = useId();
  const [pending, setPending] = useState<BotProtection | null>(null);
  const [message, setMessage] = useState<KeysAnswer | null>(null);

  const row = (value: BotProtection) => ({
    name: `${id}-protection`,
    checked: (pending ?? protection) === value,
    async onChange() {
      if (pending) return;
      setPending(value);
      setMessage(null);
      setMessage(
        await choose(value, version).catch(() => refusedKeys(NO_ANSWER)),
      );
      setPending(null);
    },
  });
  return (
    <div className="flex flex-col gap-3">
      <div
        role="radiogroup"
        aria-label="Schutz vor Bots"
        aria-busy={pending !== null}
        className="flex flex-col gap-3"
      >
        <RadioRow
          {...row("altcha")}
          label="Qatlas One"
          detail="Läuft unsichtbar auf dem eigenen Server, ohne fremden Dienst."
        />
        <RadioRow
          {...row("turnstile")}
          label="Cloudflare Turnstile"
          detail={
            hasKeys
              ? "Der Browser der Besucher lädt dafür ein Skript von Cloudflare."
              : "Dafür unten zuerst die Schlüssel hinterlegen."
          }
          disabled={!hasKeys}
        />
      </div>
      {message && <Notice tone={message.tone}>{message.message}</Notice>}
      <p className="text-muted text-sm">
        Antwortet Cloudflare nicht, übernimmt der Schutz von Qatlas One. Niemand
        ist ausgesperrt.
      </p>
    </div>
  );
}
