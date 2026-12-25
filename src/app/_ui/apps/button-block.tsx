import type { AppEntry } from "@/lib/apps";
import { RuleButton } from "../rule-button";
import { useAppScene } from "./data";
import { nextRound } from "./round";
import type { BlockOf } from "./types";

const GONE = "Diese Seite zeigt den Eintrag nicht mehr.";

/** The button of a block for the chosen entry. */
export function ButtonBlock({
  block: { id, label },
  entry,
}: {
  block: BlockOf<"button">;
  entry: AppEntry;
}) {
  const { data } = useAppScene();
  const { press, run } = data.edit ?? {};
  return (
    <RuleButton
      label={label}
      reason={
        press && run ? null : (data.lockedNote ?? "Hier wird nichts ausgelöst.")
      }
      gone={GONE}
      // The rule may have taken the entry out of the list.
      leaves={`Ausgelöst. ${GONE}`}
      press={() => press!(id, entry.id)}
      run={(runId) => run!(id, entry.id, runId)}
      onSettled={nextRound}
    />
  );
}
