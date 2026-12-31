import { MAX_PUSH_DEVICES } from "@/lib/notifications/rules";

/** What the section about this device says. Only "off" offers to allow. */
export type PhoneState =
  | "no_key"
  | "install_first"
  | "unsupported"
  | "denied"
  | "on"
  | "limit"
  | "off";

export type Device = {
  /** The instance sends to phones. */
  hasKey: boolean;
  /** iPhone or iPad, outside the app on the home screen. */
  needsInstall: boolean;
  supported: boolean;
  denied: boolean;
  /** This browser is signed up for this account. */
  isSignedUp: boolean;
  devices: number;
};

export function phoneState(device: Device): PhoneState {
  if (!device.hasKey) return "no_key";
  // Before support: Safari on iOS has no push outside the installed app.
  if (device.needsInstall) return "install_first";
  if (!device.supported) return "unsupported";
  if (device.denied) return "denied";
  if (device.isSignedUp) return "on";
  return device.devices >= MAX_PUSH_DEVICES ? "limit" : "off";
}

export const PHONE_TEXTS: Record<PhoneState, string> = {
  no_key:
    "Diese Instanz sendet nichts aufs Handy. Hinweise erscheinen in der App.",
  install_first:
    "Auf iPhone und iPad füge Qatlas One zuerst zum Home-Bildschirm hinzu: im Teilen-Menü „Zum Home-Bildschirm“. Öffne dann die App von dort.",
  unsupported: "Dieser Browser kann keine Mitteilungen empfangen.",
  denied:
    "Mitteilungen sind für diese Seite im Browser abgelehnt. Erlaube sie in den Einstellungen des Browsers und lade die Seite neu.",
  on: "Dieses Gerät bekommt Mitteilungen.",
  limit: `Du hast ${MAX_PUSH_DEVICES} Geräte angemeldet, mehr gehen nicht. Melde eines ab, das du nicht mehr nutzt.`,
  off: "Auf diesem Gerät sind Mitteilungen noch nicht erlaubt.",
};
