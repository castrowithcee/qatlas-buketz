"use client";

import { BASE_PROTECTED } from "@/app/_ui/base-locked";
import { useId, useRef, useState } from "react";
import { buttonClass } from "@/app/_ui/button";
import { propertyName, propertyRow } from "@/app/_ui/property";
import { offerUndo } from "@/app/_ui/undo";
import type { BaseEntry } from "@/lib/bases";
import { buttonRunAction, pressButtonAction } from "./button-actions";
import { cellId } from "./cell-editor";
import { useSource } from "./source";
import type { EntryField } from "./types";

/** How often and how long the status of a press is asked for. */
const WAIT_MS = 500;
const ASKS = 20;

const NO_RIGHT = "Zum Drücken musst du diese Base bearbeiten dürfen.";
const NO_RULE = "Zu diesem Knopf ist gerade keine Regel aktiv.";
const FAILED = "Die Regel konnte nicht ausgeführt werden.";

const say = (text: string) => offerUndo({ text });
const wait = () => new Promise((resolve) => setTimeout(resolve, WAIT_MS));

/** The button of an entry: sets off its rule and tells what became of it. */
export function ButtonCell({
  entry,
  field,
  labelled = false,
  within,
}: {
  entry: BaseEntry;
  field: EntryField;
  labelled?: boolean;
  within?: string;
}) {
  const { place, canEdit } = useSource();
  const [busy, setBusy] = useState(false);
  // State alone would be too late for the second click of a double one.
  const running = useRef(false);
  const reasonId = useId();
  const blocked = !canEdit ? NO_RIGHT : !field.usable ? NO_RULE : null;

  async function press() {
    if (blocked) return say(blocked);
    if (running.current) return;
    running.current = true;
    setBusy(true);
    const button = {
      baseId: place.baseId,
      tableId: place.tableId,
      entryId: entry.id,
      fieldId: field.id,
    };
    try {
      const pressed = await pressButtonAction(button);
      if (pressed.status !== "pressed") {
        return say(
          pressed.status === "unavailable"
            ? NO_RULE
            : pressed.status === "not_found"
              ? "Den Eintrag oder den Knopf gibt es nicht mehr."
              : pressed.status === "forbidden"
                ? NO_RIGHT
                : BASE_PROTECTED[pressed.status],
        );
      }
      for (let asked = 0; asked < ASKS; asked++) {
        await wait();
        const run = await buttonRunAction(button, pressed.runId);
        if (!run) return say(FAILED);
        if (run.status === "waiting") continue;
        if (run.status !== "done") {
          return say(
            run.reason === "entry_unavailable"
              ? `${FAILED} Den Eintrag gibt es nicht mehr.`
              : FAILED,
          );
        }
        return say(
          run.reason === "nothing_to_do" ? "Nichts zu tun" : "Regel ausgeführt",
        );
      }
      say("Die Regel läuft noch.");
    } catch {
      say("Das hat nicht geklappt. Prüfe die Verbindung.");
    } finally {
      running.current = false;
      setBusy(false);
    }
  }

  const button = (
    <button
      type="button"
      data-cell={cellId(entry.id, field.id, within)}
      // Not disabled: the keys of the table have to reach it, and a tap tells why.
      aria-disabled={blocked !== null || busy || undefined}
      aria-busy={busy}
      aria-describedby={blocked ? reasonId : undefined}
      title={blocked ?? undefined}
      onClick={() => void press()}
      className={`${buttonClass("secondary")} aria-disabled:text-muted shrink-0 focus-visible:-outline-offset-2 aria-disabled:border-dashed`}
    >
      <span className="truncate">{field.label ?? field.name}</span>
    </button>
  );
  const reason = blocked && (
    <span id={reasonId} className="sr-only">
      {blocked}
    </span>
  );
  return labelled ? (
    <div className={`${propertyRow} grid`}>
      <span className={propertyName}>{field.name}</span>
      <div className="flex min-w-0 flex-col items-start gap-1">
        {button}
        {blocked && (
          <span id={reasonId} className="text-muted text-[0.8125rem]">
            {blocked}
          </span>
        )}
      </div>
    </div>
  ) : (
    <div className="flex min-w-0">
      {button}
      {reason}
    </div>
  );
}
