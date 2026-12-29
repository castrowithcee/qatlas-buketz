import type { AppEntry } from "@/lib/apps";
import { RuleButton } from "../rule-button";
import { buttonStyle } from "./colors";
import { useAppScene } from "./data";
import { nextRound } from "./round";
import type { BlockOf } from "./types";

const ENTRY_GONE = "Diese Seite zeigt den Eintrag nicht mehr.";
const BUTTON_GONE = "Diesen Knopf gibt es nicht mehr.";

/** The button of a block, for the chosen entry on a page of kind list. Elsewhere it has its own, which nobody learns. */
export function ButtonBlock({
  block: { id, label, color },
  entry,
}: {
  block: BlockOf<"button">;
  entry?: AppEntry;
}) {
  const entryId = entry?.id ?? null;
  const gone = entry ? ENTRY_GONE : BUTTON_GONE;
  const { data } = useAppScene();
  const { press, run } = data.edit ?? {};
  return (
    <RuleButton
      label={label}
      style={color ? buttonStyle(color) : undefined}
      reason={
        press && run ? null : (data.lockedNote ?? "Hier wird nichts ausgelöst.")
      }
      gone={gone}
      // The rule may have taken the entry out of the list.
      leaves={`Ausgelöst. ${gone}`}
      press={() => press!(id, entryId)}
      run={(runId) => run!(id, entryId, runId)}
      onSettled={nextRound}
    />
  );
}
