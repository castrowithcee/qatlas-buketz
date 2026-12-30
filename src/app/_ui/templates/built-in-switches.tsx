"use client";

import { useRef, useState } from "react";
import type { BuiltInSwitch } from "@/lib/templates";
import { NO_ANSWER } from "../button-run";
import { SwitchMark } from "../choice";
import { Notice } from "../form";
import { SettingsList, SettingsRow } from "../settings-list";
import { switchBuiltInAction } from "./actions";
import { TEMPLATE_WORDS } from "./words";

/** A switch for each template that comes with the app, saved at once: off takes away nothing that was made of it. */
export function BuiltInSwitches({
  workspaceId,
  templates,
}: {
  workspaceId: string;
  templates: BuiltInSwitch[];
}) {
  const [error, setError] = useState<string>();
  const sending = useRef(false);

  async function change(id: string, isOn: boolean) {
    if (sending.current) return;
    sending.current = true;
    setError(undefined);
    const answer = await switchBuiltInAction(workspaceId, id, isOn).catch(
      () => ({ status: "refused" as const, message: NO_ANSWER }),
    );
    if (answer.status === "refused") setError(answer.message);
    sending.current = false;
  }

  return (
    <>
      <SettingsList label="Mitgelieferte Vorlagen">
        {templates.map(({ id, kind, name, description, isOn }) => (
          <SettingsRow
            key={id}
            title={name}
            action={
              <button
                type="button"
                role="switch"
                aria-checked={isOn}
                aria-label={name}
                onClick={() => void change(id, !isOn)}
                className="rounded-control min-h-target min-w-target flex items-center justify-center"
              >
                <SwitchMark on={isOn} />
              </button>
            }
          >
            <p>
              {TEMPLATE_WORDS[kind].one}: {description}
            </p>
          </SettingsRow>
        ))}
      </SettingsList>
      {error && <Notice tone="error">{error}</Notice>}
    </>
  );
}
