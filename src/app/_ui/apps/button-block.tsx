import { useId, useRef, useState } from "react";
import type { AppEntry } from "@/lib/apps";
import { buttonClass } from "../button";
import { followRun, NO_ANSWER, NO_RULE } from "../button-run";
import { offerUndo } from "../undo";
import { useAppScene } from "./data";
import { nextRound } from "./round";
import type { BlockOf } from "./types";

const GONE = "Diese Seite zeigt den Eintrag nicht mehr.";

const say = (text: string) => offerUndo({ text });

/** The button of a block for the chosen entry: sets off its rule and tells what became of it. */
export function ButtonBlock({
  block: { id, label },
  entry,
}: {
  block: BlockOf<"button">;
  entry: AppEntry;
}) {
  const { data } = useAppScene();
  const { press, run } = data.edit ?? {};
  const [busy, setBusy] = useState(false);
  // State alone would be too late for the second click of a double one.
  const running = useRef(false);
  const reasonId = useId();
  const reason =
    press && run ? null : (data.lockedNote ?? "Hier wird nichts ausgelöst.");

  async function start() {
    if (reason) return say(reason);
    if (running.current) return;
    running.current = true;
    setBusy(true);
    try {
      const pressed = await press!(id, entry.id);
      if (pressed.status === "gone") {
        nextRound();
        return say(GONE);
      }
      if (pressed.status !== "pressed") {
        return say(
          pressed.status === "unavailable"
            ? NO_RULE
            : "Du darfst diesen Knopf nicht drücken.",
        );
      }
      say("Die Regel läuft.");
      say(
        await followRun(
          () => run!(id, entry.id, pressed.runId),
          // The rule may have taken the entry out of the list.
          `Ausgelöst. ${GONE}`,
        ),
      );
      nextRound();
    } catch {
      say(NO_ANSWER);
    } finally {
      running.current = false;
      setBusy(false);
    }
  }

  return (
    <div className="flex min-w-0 flex-col items-start gap-1">
      <button
        type="button"
        // Not disabled: a tap tells why.
        aria-disabled={reason !== null || busy || undefined}
        aria-busy={busy}
        aria-describedby={reason ? reasonId : undefined}
        onClick={() => void start()}
        className={`${buttonClass("primary")} aria-disabled:border-control aria-disabled:bg-bg aria-disabled:text-muted aria-disabled:border-dashed`}
      >
        <span className="min-w-0 wrap-anywhere">{label}</span>
      </button>
      {busy && <span className="text-muted text-[0.8125rem]">Läuft …</span>}
      {reason && (
        <span id={reasonId} className="text-muted text-[0.8125rem]">
          {reason}
        </span>
      )}
    </div>
  );
}
