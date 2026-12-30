"use client";

import { useActionState } from "react";
import { SwitchMark } from "@/app/_ui/choice";
import { Notice } from "@/app/_ui/form";
import { SettingsRow } from "@/app/_ui/settings-list";
import { changeCalendarTitlesAction } from "./calendar-titles-actions";

const TITLE = "Titel im Kalender-Abo zeigen";

export function CalendarTitlesSetting({
  workspaceId,
  shown,
  version,
}: {
  workspaceId: string;
  shown: boolean;
  version: number;
}) {
  const [state, action, pending] = useActionState(
    changeCalendarTitlesAction.bind(null, workspaceId),
    null,
  );
  return (
    <SettingsRow
      title={TITLE}
      action={
        <form action={action}>
          <input type="hidden" name="version" value={version} />
          <input type="hidden" name="shown" value={String(!shown)} />
          <button
            type="submit"
            role="switch"
            aria-checked={shown}
            aria-label={TITLE}
            disabled={pending}
            className="rounded-control pointer-coarse:min-h-target flex min-h-9 w-fit cursor-pointer items-center"
          >
            <SwitchMark on={shown} />
          </button>
        </form>
      }
    >
      <p>
        Aus heißt: Im abonnierten Kalender steht nur „Aufgabe fällig“ mit Link,
        ohne Titel und Projekt.
      </p>
      {state && <Notice tone="error">{state.message}</Notice>}
    </SettingsRow>
  );
}
