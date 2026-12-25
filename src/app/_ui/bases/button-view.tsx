"use client";

import { useCallback, useState } from "react";
import { fetchButton } from "@/app/(app)/workspaces/[id]/bases/[baseId]/einbettung/request";
import {
  buttonRunAction,
  pressButtonAction,
} from "@/app/(app)/workspaces/[id]/bases/[baseId]/tabellen/[tableId]/button-actions";
import { BASE_AT_REST, baseLockOf } from "../base-locked";
import { NO_RULE } from "../button-run";
import { RuleButton } from "../rule-button";
import { ButtonSheet, type NamedButton } from "./button-sheet";
import { PartFrame } from "./part-frame";
import { useShown } from "./use-shown";

const GONE = "Den Eintrag oder den Knopf gibt es nicht mehr.";
const NO_RIGHT = "Zum Drücken musst du diese Base bearbeiten dürfen.";

/** A button of a base in a block of a page. It always acts on the one entry that the block names. */
export function ButtonView({
  workspaceId,
  baseId,
  button,
  name,
  isPageLocked,
  round,
  onChange,
}: {
  workspaceId: string;
  baseId: string;
  button: NamedButton;
  /** Of the base, until more is known. */
  name: string;
  isPageLocked: boolean;
  round: number;
  /** Missing where the page is only read. */
  onChange?: (button: NamedButton) => void;
}) {
  const { fieldId, entryId, label } = button;
  const load = useCallback(
    (signal: AbortSignal) =>
      fetchButton(workspaceId, baseId, { fieldId, entryId }, signal),
    [workspaceId, baseId, fieldId, entryId],
  );
  const { answer, problem, reload } = useShown(load, round);
  const [isSettingUp, setSettingUp] = useState(false);

  if (problem === "hidden") {
    return <p data-live-bar>Knopf: Keine Berechtigung</p>;
  }
  const { base, tableId, entry } = answer ?? {};
  const lock = base && baseLockOf(base);
  const pressed = tableId ? { baseId, tableId, entryId, fieldId } : null;
  const reason = !answer
    ? problem
      ? "Gerade nicht verfügbar."
      : "Wird geladen."
    : !pressed || !entry
      ? GONE
      : !answer.canPress
        ? lock
          ? BASE_AT_REST[lock]
          : NO_RIGHT
        : !answer.usable
          ? NO_RULE
          : null;
  return (
    <PartFrame
      kind="Knopf"
      name={label}
      detail={[base?.name ?? name, entry && (entry.name ?? "Ohne Namen")]
        .filter(Boolean)
        .join(" · ")}
      isBusy={!answer && !problem}
      hasFailed={problem === "failed"}
      onRetry={reload}
      onSetUp={
        base && onChange && !isPageLocked ? () => setSettingUp(true) : undefined
      }
    >
      <RuleButton
        label={label}
        reason={reason}
        gone={GONE}
        press={async () => {
          const answer = await pressButtonAction(pressed!);
          if (answer.status === "pressed") return answer;
          const { status } = answer;
          if (status === "not_found") return { status: "gone" };
          if (status === "locked" || status === "restricted") {
            // Protected just now, which the block then says.
            reload();
            return { status: "forbidden" };
          }
          return { status };
        }}
        run={(runId) => buttonRunAction(pressed!, runId)}
        onSettled={reload}
      />
      {isSettingUp && base && (
        <ButtonSheet
          base={base}
          button={{ ...button, entryName: entry?.name ?? null }}
          onClose={() => setSettingUp(false)}
          onDone={(next) => {
            setSettingUp(false);
            onChange?.(next);
          }}
        />
      )}
    </PartFrame>
  );
}
