"use client";

import { useActionState } from "react";
import { Select } from "@/app/_ui/choice";
import { Notice, SubmitButton } from "@/app/_ui/form";
import { saveTimeZoneAction } from "./actions";

export function TimeZoneForm({
  timeZone,
  zones,
}: {
  timeZone: string;
  zones: string[];
}) {
  const [state, action, busy] = useActionState(saveTimeZoneAction, null);
  return (
    <form action={action} className="flex flex-col gap-3">
      <Select
        // A reset after the action would fall back to the first default.
        key={timeZone}
        label="Zeitzone für Hinweise zu Deadlines"
        hideLabel
        name="timeZone"
        defaultValue={timeZone}
        options={zones.map((name) => ({ id: name, name }))}
      />
      {state && <Notice tone={state.tone}>{state.message}</Notice>}
      <p className="text-muted text-sm">Für Hinweise zu Deadlines.</p>
      <div>
        <SubmitButton busy={busy}>Zeitzone speichern</SubmitButton>
      </div>
    </form>
  );
}
