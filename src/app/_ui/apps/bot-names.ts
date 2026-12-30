export const BOT_PROTECTION_NAMES = {
  altcha: "Qatlas One",
  turnstile: "Cloudflare Turnstile",
} as const;
/** What an app can choose. */
export const APP_BOT_PROTECTION_NAMES = {
  workspace: "Wie im Workspace",
  ...BOT_PROTECTION_NAMES,
} as const;
/** When the sign-in of an app asks. */
export const BOT_MOMENT_NAMES = {
  failures: "Ab dem dritten Fehlversuch",
  always: "Immer",
} as const;
