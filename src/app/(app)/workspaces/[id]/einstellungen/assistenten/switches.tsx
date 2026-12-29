"use client";

import { useRef, useState } from "react";
import { NO_ANSWER } from "@/app/(app)/workspaces/[id]/projekte/[projectId]/aufgaben/detail/use-send";
import { SwitchMark } from "@/app/_ui/choice";
import { Notice } from "@/app/_ui/form";
import { SettingsList, SettingsRow } from "@/app/_ui/settings-list";
import type { ProviderAccess } from "@/lib/assistants/settings";
import type { AssistantAnswer } from "./actions";

/** A switch for each provider, saved at once: off takes nothing away for good. */
export function AssistantSwitches({
  providers,
  allow,
}: {
  providers: ProviderAccess[];
  allow: (provider: string, allowed: boolean) => Promise<AssistantAnswer>;
}) {
  const [answer, setAnswer] = useState<AssistantAnswer>();
  const sending = useRef(false);

  async function change(provider: string, allowed: boolean) {
    if (sending.current) return;
    sending.current = true;
    setAnswer(undefined);
    setAnswer(
      await allow(provider, allowed).catch(() => ({
        tone: "error" as const,
        message: NO_ANSWER,
      })),
    );
    sending.current = false;
  }

  return (
    <>
      <SettingsList label="Verbindung mit Assistenten">
        {providers.map(({ key, name, company, allowed }) => (
          <SettingsRow
            key={key}
            title={name}
            action={
              <button
                type="button"
                role="switch"
                aria-checked={allowed}
                aria-label={`${name} erlauben`}
                onClick={() => void change(key, !allowed)}
                className="rounded-control min-h-target min-w-target flex items-center justify-center"
              >
                <SwitchMark on={allowed} />
              </button>
            }
          >
            <span>Von {company}</span>
          </SettingsRow>
        ))}
      </SettingsList>
      {answer && <Notice tone={answer.tone}>{answer.message}</Notice>}
    </>
  );
}
