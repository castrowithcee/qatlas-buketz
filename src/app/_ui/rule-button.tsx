import { useId, useRef, useState, type CSSProperties } from "react";
import type { ButtonRun } from "@/lib/automations/buttons";
import { buttonClass } from "./button";
import { followRun, isFailedRun, NO_ANSWER, NO_RULE } from "./button-run";
import { offerUndo } from "./undo";

export type PressAnswer =
  | { status: "pressed"; runId: string }
  | { status: "unavailable" | "forbidden" | "gone" };

/** A button that sets off a rule for an entry, wherever it stands, and tells what became of it. */
export function RuleButton({
  label,
  style,
  reason,
  gone,
  leaves,
  press,
  run,
  onSettled,
}: {
  label: string;
  /** A color of its own, which it keeps while it cannot be pressed. */
  style?: CSSProperties;
  /** Why it cannot be pressed. */
  reason: string | null;
  /** Told when there is nothing to press any more. */
  gone: string;
  /** Told when the run is not there to be asked for any more. */
  leaves?: string;
  press: () => Promise<PressAnswer>;
  run: (runId: string) => Promise<Pick<ButtonRun, "status" | "reason"> | null>;
  /** The entry may be another one by now. */
  onSettled?: () => void;
}) {
  const [busy, setBusy] = useState(false);
  // State alone would be too late for the second click of a double one.
  const running = useRef(false);
  const reasonId = useId();

  const say = (text: string, failed = false) =>
    offerUndo({ text, failed, key: `rule:${reasonId}` });
  const told = (text: string) => `„${label}“: ${text}`;

  async function start() {
    if (reason) return say(reason);
    if (running.current) return;
    running.current = true;
    setBusy(true);
    try {
      const pressed = await press();
      if (pressed.status === "gone") {
        onSettled?.();
        return say(gone, true);
      }
      if (pressed.status !== "pressed") {
        return say(
          pressed.status === "unavailable"
            ? NO_RULE
            : "Du darfst diesen Knopf nicht drücken.",
          true,
        );
      }
      say(told("Die Regel läuft."));
      const outcome = await followRun(() => run(pressed.runId), leaves);
      say(told(outcome), isFailedRun(outcome));
      onSettled?.();
    } catch {
      say(NO_ANSWER, true);
    } finally {
      running.current = false;
      setBusy(false);
    }
  }

  return (
    <div className="flex min-w-0 flex-col items-start gap-1">
      <button
        type="button"
        style={style}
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
