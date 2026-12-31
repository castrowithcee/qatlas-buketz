import type { WrongTurnstileKeys } from "@/lib/bot-protection";
import type { WidgetProblem } from "@/lib/bot-protection/widget";

/** What is said of the keys of a widget of Cloudflare Turnstile. `hostname` is the address of the instance. */

export type KeysAnswer = {
  tone: "info" | "error";
  message: string;
  /** After a conflict, what is stored now. Null while nothing is. */
  version?: string | null;
};

export const SAVED: KeysAnswer = {
  tone: "info",
  message: "Schlüssel geprüft und gespeichert.",
};
export const REMOVED: KeysAnswer = {
  tone: "info",
  message: "Schlüssel entfernt. Qatlas One schützt jetzt selbst.",
};
export const refusedKeys = (message: string): KeysAnswer => ({
  ...{ tone: "error", message },
});
export const conflictOf = (version: string | null): KeysAnswer => ({
  ...refusedKeys(
    "Die Einstellungen wurden inzwischen geändert. Wenn du es noch einmal versuchst, ersetzt du das.",
  ),
  version,
});

export const wrongKeys = (
  status: WrongTurnstileKeys["status"],
  hostname: string,
): KeysAnswer =>
  refusedKeys(
    {
      wrong_secret:
        "Cloudflare kennt den geheimen Schlüssel nicht. Kopiere ihn noch einmal aus den Einstellungen des Widgets.",
      mismatch: `Die beiden Schlüssel gehören nicht zum selben Widget, oder das Widget gilt nicht für ${hostname}. Prüfe beides bei Cloudflare.`,
      expired_token:
        "Die Prüfung hat zu lange gedauert. Versuche es noch einmal.",
      unavailable:
        "Der Server von Qatlas One bekommt von Cloudflare gerade keine Antwort. Versuche es später noch einmal. Bleibt es dabei, muss der Server challenges.cloudflare.com erreichen dürfen.",
      invalid:
        "Das sind keine Schlüssel von Cloudflare Turnstile. Kopiere beide vollständig aus den Einstellungen des Widgets.",
    }[status],
  );

/** What went wrong in the browser already, before the server was asked. */
export const widgetProblem = (
  problem: WidgetProblem,
  hostname: string,
): KeysAnswer =>
  refusedKeys(
    {
      blocked:
        "Dein Browser lädt das Skript von Cloudflare nicht. Meist hält es ein Werbeblocker oder das Netzwerk auf. Erlaube challenges.cloudflare.com und versuche es noch einmal.",
      silent:
        "Cloudflare antwortet deinem Browser nicht. Versuche es später noch einmal.",
      site_key:
        "Cloudflare kennt den Websiteschlüssel nicht. Kopiere ihn noch einmal aus den Einstellungen des Widgets.",
      hostname: `Das Widget gilt nicht für diese Adresse. Trage bei Cloudflare ${hostname} als Hostname ein und versuche es noch einmal.`,
      failed:
        "Cloudflare hat deinen Browser nicht bestätigt. Versuche es noch einmal.",
    }[problem],
  );
