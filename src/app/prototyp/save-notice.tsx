"use client";

import { Button } from "../_ui/button";
import { SaveMark } from "../_ui/save-state";
import { usePrototype } from "./store";

/** State of one saved part, with the way out when the server did not take it. */
export function SaveNotice({ part }: { part: string }) {
  const { saves, retry, discard } = usePrototype();
  const save = saves[part];
  if (!save) return null;
  if (save.state !== "failed") {
    return <SaveMark state={save.state} />;
  }
  return (
    <div
      role="alert"
      className="bg-negative-soft text-negative flex flex-wrap items-center gap-x-2 rounded-md py-1 pr-1 pl-3 text-sm"
    >
      <span className="flex-1 py-1">
        Nicht gesendet. Dein Stand bleibt auf diesem Gerät.
      </span>
      <Button look="quiet" icon="retry" onClick={() => retry(part)}>
        Erneut senden
      </Button>
      <Button look="quiet" onClick={() => discard(part)}>
        Verwerfen
      </Button>
    </div>
  );
}
