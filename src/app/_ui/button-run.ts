import type { ButtonRun } from "@/lib/automations/buttons";

/** What is told of a press of a button, wherever it is. */

/** How often and how long the status of a press is asked for. */
const WAIT_MS = 500;
const ASKS = 20;

export const NO_RULE = "Zu diesem Knopf ist gerade keine Regel aktiv.";
export const NO_ANSWER = "Das hat nicht geklappt. Prüfe die Verbindung.";
const FAILED = "Die Regel konnte nicht ausgeführt werden.";

const wait = () => new Promise((resolve) => setTimeout(resolve, WAIT_MS));

/** Whether the outcome told by followRun is a failure. */
export const isFailedRun = (outcome: string) => outcome.startsWith(FAILED);

/** What became of a run once it is over, asked for until then. `gone` is told for a run that there is no more. */
export async function followRun(
  read: () => Promise<Pick<ButtonRun, "status" | "reason"> | null>,
  gone = FAILED,
): Promise<string> {
  for (let asked = 0; asked < ASKS; asked++) {
    await wait();
    const run = await read();
    if (!run) return gone;
    if (run.status === "waiting") continue;
    if (run.status !== "done") {
      return run.reason === "entry_unavailable"
        ? `${FAILED} Den Eintrag gibt es nicht mehr.`
        : FAILED;
    }
    return run.reason === "nothing_to_do"
      ? "Nichts zu tun"
      : "Regel ausgeführt";
  }
  return "Die Regel läuft noch.";
}
