import type { AccountEvent } from "@/lib/accounts/administration";
import { SETTING_LABELS } from "@/lib/accounts/events";
import { fileSize } from "@/app/_ui/files/size";
import type { LogDetail, LogRow } from "@/app/_ui/log/log";

const INVITED = "Eingeladene Person";
const CHANGES = { set: "Gesetzt", changed: "Geändert", removed: "Entfernt" };

const isObject = (value: unknown) =>
  value !== null && typeof value === "object";

const isNested = (value: unknown): boolean =>
  Array.isArray(value) ? value.some(isObject) : isObject(value);

/** Any JSON in words, also of a setting that is added later. */
export function readable(value: unknown): string {
  if (value === null || value === undefined || value === "") return "Nichts";
  if (typeof value === "boolean") return value ? "Ja" : "Nein";
  if (typeof value !== "object") return String(value);
  if (Array.isArray(value)) {
    if (value.length === 0) return "Nichts";
    return value.map(readable).join(value.some(isNested) ? "\n" : ", ");
  }
  const entries = Object.entries(value);
  if (entries.length === 0) return "Nichts";
  return entries
    .map(([key, item]) =>
      isNested(item)
        ? `${key}:\n${readable(item).replace(/^/gm, "  ")}`
        : `${key}: ${readable(item)}`,
    )
    .join("\n");
}

function sentence(event: AccountEvent): string {
  const { action, target, workspace, setting, details } = event;
  const person = target?.name ?? INVITED;
  const space = `den Workspace „${workspace?.name ?? workspace?.id}“`;
  switch (action) {
    case "locked":
      return `hat das Konto von ${person} gesperrt`;
    case "unlocked":
      return `hat das Konto von ${person} entsperrt`;
    case "password_reset":
      return `hat das Passwort von ${person} zurückgesetzt`;
    case "second_factor_reset":
      return `hat den zweiten Faktor von ${person} zurückgesetzt`;
    case "second_factor_enabled":
      return "hat einen zweiten Faktor eingerichtet";
    case "account_invited":
      return `hat ${person} eingeladen`;
    case "deleted":
      return `hat das Konto von ${person} gelöscht`;
    case "workspace_created":
      return `hat ${space} angelegt`;
    case "workspace_deleted":
      return `hat ${space} gelöscht`;
    case "workspace_restored":
      return `hat ${space} zurückgeholt`;
    case "workspace_purged":
      return `hat ${space} endgültig gelöscht`;
    case "storage_limit_changed":
      return `hat die Speichergrenze für ${space} geändert`;
    case "setting_changed":
      return `hat die Einstellung „${SETTING_LABELS[setting!] ?? setting}“ geändert`;
    case "version_changed":
      return `läuft in Version ${details?.secret === false ? readable(details.after) : "unbekannt"}`;
  }
}

function details({ action, target, details }: AccountEvent): LogDetail[] {
  if (action === "workspace_created" && target) {
    return [{ label: "Erster Owner", value: target.name ?? INVITED }];
  }
  if (!details) return [];
  if (details.secret) {
    return [{ label: "Änderung", value: CHANGES[details.change] }];
  }
  const { before, after } = details;
  // Before the first change of a version nothing is known.
  if (action === "version_changed" && before === null) return [];
  if (action === "storage_limit_changed") {
    const limit = (value: unknown) =>
      typeof value === "number" ? fileSize(value) : "Ohne Grenze";
    return [{ label: "Grenze", before: limit(before), after: limit(after) }];
  }
  return [
    { label: "Änderung", before: readable(before), after: readable(after) },
  ];
}

export function toLogRow(event: AccountEvent): LogRow {
  const byItself =
    event.action === "workspace_purged" || event.action === "version_changed";
  const who = event.actor?.name ?? (byItself ? "Qatlas One" : "Unbekannt");
  return {
    id: event.id,
    at: event.createdAt.toISOString(),
    avatar:
      !event.actor && byItself
        ? { kind: "system", name: who }
        : { kind: "person", name: who, id: event.actor?.id },
    who,
    what: sentence(event),
    details: details(event),
  };
}
