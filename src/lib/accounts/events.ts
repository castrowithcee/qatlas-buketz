/** What the log of the instance knows, without server code, so that pages may use it too. */

export const EVENT_LABELS = {
  locked: "Konto gesperrt",
  unlocked: "Konto entsperrt",
  password_reset: "Passwort zurückgesetzt",
  second_factor_reset: "Zweitfaktor zurückgesetzt",
  second_factor_enabled: "Zweiten Faktor eingerichtet",
  account_invited: "Konto eingeladen",
  deleted: "Konto gelöscht",
  workspace_created: "Workspace angelegt",
  workspace_deleted: "Workspace gelöscht",
  workspace_restored: "Workspace zurückgeholt",
  workspace_purged: "Workspace endgültig gelöscht",
  storage_limit_changed: "Speichergrenze geändert",
  setting_changed: "Einstellung geändert",
  version_changed: "Andere Version von Qatlas One",
};

export type AccountEventAction = keyof typeof EVENT_LABELS;

export const EVENT_GROUPS = {
  accounts: {
    label: "Konten",
    actions: [
      "locked",
      "unlocked",
      "password_reset",
      "second_factor_reset",
      "second_factor_enabled",
      "account_invited",
      "deleted",
    ],
  },
  workspaces: {
    label: "Workspaces",
    actions: [
      "workspace_created",
      "workspace_deleted",
      "workspace_restored",
      "workspace_purged",
      "storage_limit_changed",
    ],
  },
  settings: { label: "Einstellungen", actions: ["setting_changed"] },
  operation: { label: "Betrieb", actions: ["version_changed"] },
} satisfies Record<string, { label: string; actions: AccountEventAction[] }>;

export type AccountEventGroup = keyof typeof EVENT_GROUPS;

/** A setting without a name here is shown by its key. */
export const SETTING_LABELS: Record<string, string> = {
  "webhooks.allowed_networks": "Erlaubte Netze für Webhooks",
  "push.allowed_networks": "Erlaubte Netze für Mitteilungen",
  "trash.max_days": "Höchste Aufbewahrung im Papierkorb",
  "link_previews.enabled": "Linkvorschauen",
  "release_check.enabled": "Suche nach neuen Versionen",
  "backup.external": "Eigene Sicherung",
  "sync.stream_limits": "Grenzen offener Verbindungen",
  "api.limits": "Grenzen der API",
  "sign_in.turnstile": "Turnstile für die Anmeldung",
};
