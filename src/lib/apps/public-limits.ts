/** How much a public app takes without an account. Safe for the browser. As at app.base_app_public. */

export type PublicAppLimits = {
  /** New entries on a day of the base, with every run of a rule that they set off. */
  dailyEntries: number;
  /** New entries within ten minutes from one address on the internet, which a whole Wi-Fi has in common. */
  addressEntries: number;
};
export const DEFAULT_PUBLIC_APP_LIMITS: PublicAppLimits = {
  dailyEntries: 1_000,
  addressEntries: 20,
};
export const PUBLIC_APP_LIMIT_BOUNDS: Record<
  keyof PublicAppLimits,
  { min: number; max: number }
> = {
  dailyEntries: { min: 1, max: 10_000 },
  addressEntries: { min: 1, max: 1_000 },
};
export const SEND_WINDOW_SECONDS = 600;
/** Attempts in the same time that lead to no entry, or five times addressEntries if that is more. */
export const MAX_FAILED_SENDS = 100;
/** Links to change what was sent that open nothing, in the same time and from one address. */
export const MAX_WRONG_SECRETS = 20;
/** Whether whoever sends a form gets a link to change that again, and how many days a new one lasts. */
export type PublicAppEditLinks = { isOn: boolean; days: number };
export const EDIT_DAYS_BOUNDS = { min: 1, max: 90 };
/** What a filled in form may come to, with the longest text that one field takes. */
export const PUBLIC_FORM_MAX_BYTES = 250_000;
