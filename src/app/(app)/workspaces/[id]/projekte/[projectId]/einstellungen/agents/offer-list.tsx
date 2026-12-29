"use client";

import { useState, useTransition } from "react";
import { Avatar } from "@/app/_ui/actor";
import { SwitchMark } from "@/app/_ui/choice";
import { Notice } from "@/app/_ui/form";
import { SettingsList, SettingsRow } from "@/app/_ui/settings-list";
import { offerAgentAction } from "./actions";

export type OfferRow = {
  id: string;
  name: string;
  description: string;
  offered: boolean;
};

export function OfferList({
  projectId,
  agents,
}: {
  projectId: string;
  agents: OfferRow[];
}) {
  const [message, setMessage] = useState<string | null>(null);
  const [busy, start] = useTransition();
  return (
    <>
      {message && <Notice tone="error">{message}</Notice>}
      <SettingsList label="Für alle hier wählbar">
        {agents.map(({ id, name, description, offered }) => (
          <SettingsRow
            key={id}
            icon={<Avatar name={name} agent />}
            title={name}
            action={
              <button
                type="button"
                role="switch"
                aria-checked={offered}
                aria-busy={busy}
                aria-label={`${name} freigeben`}
                className="rounded-control min-h-target flex items-center"
                onClick={() =>
                  start(async () =>
                    setMessage(await offerAgentAction(projectId, id, !offered)),
                  )
                }
              >
                <SwitchMark on={offered} />
              </button>
            }
          >
            {description && <span>{description}</span>}
          </SettingsRow>
        ))}
      </SettingsList>
    </>
  );
}
