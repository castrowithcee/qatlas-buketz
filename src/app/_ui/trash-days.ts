import type { TrashDays } from "@/lib/workspaces/trash-days";

/** What the two forms for the time of the trash and their server actions share. */
export type TrashFormState = {
  tone: "info" | "error";
  message: string;
  invalid?: boolean;
  /** Kept in the form after a refusal. */
  entered?: { choice: string; own: string; version: string };
  /** A shorter time that waits for its confirmation; days as entered. */
  confirm?: { entries: number; days: string };
} | null;

export function daysLabel(days: TrashDays): string {
  if (days === "unlimited") return "unbegrenzt";
  if (days === 365) return "12 Monate";
  if (days === 730) return "2 Jahre";
  // With their leap days.
  if (days === 1826) return "5 Jahre";
  if (days === 3653) return "10 Jahre";
  return days === 1 ? "1 Tag" : `${days} Tage`;
}

/** What the form says; days is NaN when it is no number. */
export function enteredDays(form: FormData) {
  const choice = String(form.get("choice") ?? "");
  const own = String(form.get("own") ?? "").trim();
  const days: TrashDays =
    choice === "unlimited"
      ? "unlimited"
      : Number((choice === "own" ? own : choice) || NaN);
  return { choice, own, version: String(form.get("version") ?? ""), days };
}

/** The confirmed number of entries, only for the time it was shown for. */
export function confirmedFor(form: FormData, days: TrashDays): number | null {
  const [entries, shownFor] = String(form.get("confirmed") ?? "").split(":");
  return shownFor === String(days) ? Number(entries) : null;
}

export function lossMessage(entries: number, whose: string): string {
  if (entries === 0) {
    return "Die Aufbewahrung wird kürzer. Jetzt wird dadurch nichts gelöscht. Bitte bestätige die Verkürzung.";
  }
  const what =
    entries === 1
      ? `1 Eintrag im Papierkorb ${whose} ist damit abgelaufen und wird`
      : `${entries} Einträge im Papierkorb ${whose} sind damit abgelaufen und werden`;
  return `${what} endgültig gelöscht. Das lässt sich nicht rückgängig machen.`;
}
