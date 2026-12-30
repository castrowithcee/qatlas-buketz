/** The address of an app below /a/: the name that whoever manages its base chose, or its id. Also for the browser. */

export const APP_ADDRESS_MIN_LENGTH = 2;
export const APP_ADDRESS_MAX_LENGTH = 50;

const NAME = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const ID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
/** What Qatlas One itself may want to use there. A name that is given once stays, so the list can only grow for new ones. */
const RESERVED = new Set([
  "abmelden",
  "admin",
  "anmelden",
  "anmeldung",
  "api",
  "app",
  "apps",
  "qatlas-one",
  "einladung",
  "einstellungen",
  "hilfe",
  "icon",
  "konto",
  "lizenzen",
  "manifest",
  "neu",
  "passwort",
  "public",
  "static",
  "symbol",
]);

const isName = (value: string) =>
  value.length >= APP_ADDRESS_MIN_LENGTH &&
  value.length <= APP_ADDRESS_MAX_LENGTH &&
  NAME.test(value) &&
  // Never what could be an id, however it is written.
  !/^[0-9a-f]{32}$/.test(value.replaceAll("-", ""));

/** A name that somebody chooses, as it is stored. */
export function checkAppAddress(
  chosen: string,
):
  | { status: "ok"; address: string }
  | { status: "invalid_address" | "reserved_address" } {
  const address = chosen.trim().toLowerCase();
  if (!isName(address)) return { status: "invalid_address" };
  return RESERVED.has(address)
    ? { status: "reserved_address" }
    : { status: "ok", address };
}

/** An address that came from outside, as it is looked up. Null for what cannot be one of an app. */
export function readAppAddress(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const address = value.toLowerCase();
  return isName(address) || ID.test(address) ? address : null;
}
