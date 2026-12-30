import { alertContents } from "@/lib/notifications/text";

/** As the choice of the threshold reads. */
export const thresholdLabel = (contents: number): string =>
  `Ab ${contents.toLocaleString("de-DE")} ${contents === 1 ? "Inhalt" : "Inhalten"} in 10 Minuten`;

export const MUTE_LABEL = "Für dieses Token nicht mehr melden";
export const MUTED =
  "Für dieses Token gibt es dazu keine Hinweise mehr. Der Vorgang bleibt im Protokoll.";

export const moreCameText = (contents: number): string =>
  `Inzwischen kam mehr dazu: Es sind jetzt ${alertContents(contents)}. Sieh nach und markiere dann erneut als geprüft.`;
