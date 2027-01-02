import type { AuditContent, AuditPlace } from "@/lib/audit";
import { assistantOf, PROVIDERS } from "@/lib/assistants/catalog";
import type { BaseProtection } from "@/lib/bases/rules";
import type { StatusCategory } from "@/lib/catalogs/rules";
import { SYMBOL_COLORS } from "@/lib/symbols/rules";
import { BUILT_INS } from "@/lib/templates/built-in";
import { readable } from "@/app/(app)/admin/protokoll/rows";
import {
  APP_BOT_PROTECTION_NAMES,
  BOT_MOMENT_NAMES,
} from "@/app/_ui/apps/bot-names";
import { auditKind } from "@/app/_ui/audit-labels";
import { COLOR_LABELS } from "@/app/_ui/color";
import { BASE_FIELD_TYPE_LABELS } from "@/app/_ui/field-type-labels";
import { COLOR_NAMES, LABELS as SYMBOL_NAMES } from "@/app/_ui/symbol-names";
import {
  TOKEN_RIGHT_SWITCHES,
  type TokenLevels,
  type TokenRight,
} from "@/lib/tokens/levels";
import { pauseLabels } from "@/app/_ui/webhooks/labels";
import * as baseWebhooks from "../bases/[baseId]/einstellungen/webhooks/labels";
import * as baseRules from "../bases/[baseId]/regeln/labels";
import { pauseText as basePauseText } from "../bases/[baseId]/regeln/sentence";
import { CATEGORY_LABELS } from "../kataloge/labels";
import { HISTORY_ACCESS_NAMES } from "../projekte/[projectId]/einstellungen/history-access-names";
import * as rules from "../projekte/[projectId]/einstellungen/regeln/labels";
import { pauseText } from "../projekte/[projectId]/einstellungen/regeln/sentence";
import { SHARING_NAMES } from "../projekte/[projectId]/einstellungen/sharing-names";
import * as webhooks from "../projekte/[projectId]/einstellungen/webhooks/labels";
import { CHAT_LEVEL_WORDS, levelsText } from "../../../konto/tokens/words";
import { momentText, placeName } from "./change";

/** Words for changes of tokens and settings, whose states are told in src/lib/audit/. */

export const isAboutSettings = (action: string, kind: string) =>
  action === "tokens" ||
  // The settings of the log itself have their words with their kind.
  (action === "settings" && !kind.startsWith("audit_"));

/** The rest of the sentence after who did it, for a line with one content that the reader sees. */
export function settingsSentence({
  kind,
  title,
  before,
  after,
}: AuditContent): string {
  const words = auditKind(kind);
  const what = !title
    ? words.a
    : `${words.the} ${kind === "webhook" ? "an " : ""}„${title}“`;
  if (kind === "token") {
    const cause = after?.cause;
    if ("assistant" in (before ?? after ?? {})) {
      const whom = title ? `den Assistenten „${title}“` : "einen Assistenten";
      if (before && !cause && after) return `hat ${whom} geändert`;
      if (!before) return `hat ${whom} mit dem Workspace verbunden`;
      const how =
        cause === "password"
          ? "mit einem neuen Passwort "
          : cause === "locked"
            ? "mit der Sperre des Kontos "
            : "";
      return `hat ${how}${whom} vom Workspace getrennt`;
    }
    if (cause === "password")
      return `hat mit einem neuen Passwort ${what} beendet`;
    if (cause === "locked")
      return `hat mit der Sperre des Kontos ${what} beendet`;
    if (before && after) return `hat ${what} geändert`;
    // Not whether the token was made or revoked: it may have been there before, or go on, in another workspace.
    const whom = title ? `dem Token „${title}“` : "einem Token";
    return `hat ${whom} ${after ? "Zugriff gegeben" : "den Zugriff entzogen"}`;
  }
  if (kind === "audit_alert" && title) {
    return `hat die Meldung zum Token „${title}“ geändert`;
  }
  // How a project uses a field.
  const isUse = kind === "field" && "target" in (after ?? before ?? {});
  if (!before) {
    return `hat ${what} ${isUse ? "zum Projekt hinzugefügt" : "angelegt"}`;
  }
  if (!after) {
    return `hat ${what} ${isUse ? "aus dem Projekt entfernt" : "gelöscht"}`;
  }
  const keys = Object.keys(after).filter((key) => key !== "cause");
  const only = keys.length === 1 ? keys[0] : null;
  const verb =
    only === "name"
      ? "umbenannt"
      : only === "archived"
        ? after.archived
          ? "archiviert"
          : "wieder geöffnet"
        : only === "paused"
          ? after.paused
            ? "angehalten"
            : "fortgesetzt"
          : "geändert";
  return `hat ${what} ${verb}`;
}

/** Undefined for a value that this code does not know. */
type Format = (
  value: unknown,
  inBase: boolean,
  timeZone?: string,
) => string | undefined;

const from =
  (names: Record<string, string>): Format =>
  (value) =>
    typeof value === "string" && Object.hasOwn(names, value)
      ? names[value]
      : undefined;
const listOf =
  (one: (item: unknown, inBase: boolean) => string): Format =>
  (value, inBase) =>
    Array.isArray(value)
      ? value.map((item) => one(item, inBase)).join(", ") || "Nichts"
      : undefined;
const yesNo: Format = (value) =>
  typeof value === "boolean" ? readable(value) : undefined;
const onOff: Format = (value) =>
  typeof value === "boolean" ? (value ? "An" : "Aus") : undefined;
const days: Format = (value) =>
  value === null
    ? "Unbegrenzt"
    : typeof value === "number"
      ? `${value} ${value === 1 ? "Tag" : "Tage"}`
      : undefined;
const word = from({ set: "Gesetzt", changed: "Geändert", removed: "Entfernt" });
const text: Format = (value) => (typeof value === "string" ? value : undefined);
const names = listOf((item) => `„${String(item)}“`);

const WORDS: Record<string, [string, Format]> = {
  name: ["Name", text],
  assistant: ["Assistent", (value) => assistantOf(value)?.name],
  readOnly: ["Recht", (value) => (value ? "Nur lesen" : "Lesen und schreiben")],
  levels: ["Stufen", (value) => levelsText(value as TokenLevels)],
  chat: ["Chat", from(CHAT_LEVEL_WORDS)],
  withheld: [
    "Ohne Zusatzrecht",
    listOf((right) => TOKEN_RIGHT_SWITCHES[right as TokenRight]),
  ],
  granted: [
    "Mit Zusatzrecht",
    listOf((right) => TOKEN_RIGHT_SWITCHES[right as TokenRight]),
  ],
  places: [
    "Umfang",
    (value) =>
      value === null
        ? "Ganzer Workspace"
        : listOf((place) => placeName(place as AuditPlace))(value, false),
  ],
  expiresAt: [
    "Gültig",
    (value, _inBase, timeZone) =>
      value === null
        ? "Unbegrenzt"
        : typeof value === "string"
          ? `Bis ${momentText(value, timeZone!)}`
          : undefined,
  ],
  cause: [
    "Grund",
    (value, inBase) => {
      const account = "Das Konto der Regel";
      return (
        from({
          password: "Neues Passwort",
          locked: "Konto gesperrt",
          unused: "90 Tage nicht benutzt",
          reused: "Zugang ein zweites Mal verwendet",
          ...pauseLabels(inBase ? "die Base" : "das Projekt"),
        })(value, inBase) ??
        (inBase ? basePauseText : pauseText)(value as never, account) ??
        undefined
      );
    },
  ],
  trashDays: ["Papierkorb", days],
  historyDays: ["Verlauf", days],
  chatDays: ["Nachrichten im Chat", days],
  chatDaysFrom: [
    "Gültig ab",
    (value, _inBase, timeZone) =>
      typeof value === "string" ? momentText(value, timeZone!) : undefined,
  ],
  publicShares: ["Öffentliche Freigaben", onOff],
  publicApps: ["Öffentliche Apps", onOff],
  boardGuests: ["Gäste auf Boards", onOff],
  calendarTitles: ["Titel im Kalender-Abo", onOff],
  blockedAssistants: [
    "Abgeschaltete Assistenten",
    listOf(
      (key) =>
        PROVIDERS.find((provider) => provider.key === key)?.name ?? String(key),
    ),
  ],
  builtInTemplatesOff: [
    "Ausgeschaltete Vorlagen",
    listOf(
      (id) =>
        BUILT_INS.find((template) => template.id === id)?.name ?? "Unbekannt",
    ),
  ],
  botProtection: ["Schutz vor Bots", from(APP_BOT_PROTECTION_NAMES)],
  alwaysAtSignIn: [
    "Prüfung bei der Anmeldung",
    (value) =>
      typeof value === "boolean"
        ? BOT_MOMENT_NAMES[value ? "always" : "failures"]
        : undefined,
  ],
  turnstileKeys: ["Schlüssel von Turnstile", word],
  symbolIcon: [
    "Symbol",
    (value) =>
      value === null
        ? "Ohne Symbol"
        : (SYMBOL_NAMES.get(value as string) ?? undefined),
  ],
  symbolColor: [
    "Farbe des Symbols",
    (value) =>
      value === null
        ? "Ohne Farbe"
        : (COLOR_NAMES[(SYMBOL_COLORS as readonly unknown[]).indexOf(value)] ??
          text(value, false)),
  ],
  symbolImage: ["Bild des Symbols", word],
  instructions: ["Anweisungen für Agents", word],
  content: ["Inhalt", word],
  archived: ["Archiviert", yesNo],
  code: ["Kürzel", text],
  hidesShortIds: [
    "Nummern der Aufgaben",
    (value) =>
      typeof value === "boolean"
        ? value
          ? "Ausgeblendet"
          : "Angezeigt"
        : undefined,
  ],
  historyAccess: ["Verlauf sehen", from(HISTORY_ACCESS_NAMES)],
  sharing: ["Aufgaben teilen", from(SHARING_NAMES)],
  statusList: ["Statusliste", text],
  typeList: ["Typenliste", text],
  protection: [
    "Schutz",
    from({
      none: "Ohne",
      locked: "Gesperrt",
      restricted: "Eingeschränkt",
    } satisfies Record<BaseProtection, string>),
  ],
  timeZone: ["Zeitzone", text],
  host: ["Empfänger", text],
  events: [
    "Ereignisse",
    listOf((event) => {
      const all = { ...webhooks.EVENT_LABELS, ...baseWebhooks.EVENT_LABELS };
      return from(all)(event, false) ?? String(event);
    }),
  ],
  allTables: ["Alle Tabellen", yesNo],
  paused: ["Pausiert", yesNo],
  trigger: [
    "Auslöser",
    from({ ...rules.TRIGGER_LABELS, ...baseRules.TRIGGER_LABELS }),
  ],
  action: [
    "Aktion",
    (value, inBase) =>
      from((inBase ? baseRules : rules).ACTION_LABELS)(value, inBase),
  ],
  address: ["Adresse", word],
  secret: ["Geheimnis", word],
  tables: ["Tabellen", word],
  triggerDetails: ["Einzelheiten des Auslösers", word],
  actionDetails: ["Einzelheiten der Aktion", word],
  account: ["Konto, für das es läuft", word],
  active: ["Aktiv", yesNo],
  category: [
    "Kategorie",
    from(CATEGORY_LABELS satisfies Record<StatusCategory, string>),
  ],
  isDefaultDone: ["Erledigt-Status", yesNo],
  isDefault: ["Standard für neue Projekte", yesNo],
  color: ["Farbe", from(COLOR_LABELS)],
  terms: ["Wörter", names],
  type: ["Feldtyp", from(BASE_FIELD_TYPE_LABELS)],
  scope: [
    "Gehört zu",
    from({ project: "Einem Projekt", workspace: "Workspace" }),
  ],
  options: ["Optionen", names],
  inactiveOptions: ["Deaktivierte Optionen", names],
  optionColor: ["Farbe der Optionen", word],
  optionIcon: ["Symbol der Optionen", word],
  target: ["Gilt für", from({ task: "Aufgaben", project: "Projekt" })],
  required: ["Pflichtfeld", yesNo],
  alwaysShown: ["Leer anzeigen", yesNo],
  description: ["Beschreibung", word],
  defaultValue: ["Standardwert", word],
};

/**
 * The log leaves out levels, withheld and expiresAt where nothing is restricted, chat where there is none, and granted
 * where nothing is turned on. Next to a side that has them, the other says so too, else the change would not show.
 */
function completed(
  state: Record<string, unknown> | null,
  other: Record<string, unknown> | null,
): Record<string, unknown> | null {
  if (!state || !("readOnly" in state) || !other) return state;
  return {
    ...state,
    ...("levels" in other &&
      !("levels" in state) && {
        levels: { projects: "manage", knowledge: "manage", bases: "manage" },
      }),
    ...("chat" in other && !("chat" in state) && { chat: "none" }),
    ...("withheld" in other && !("withheld" in state) && { withheld: [] }),
    ...("granted" in other && !("granted" in state) && { granted: [] }),
    ...("expiresAt" in other && !("expiresAt" in state) && { expiresAt: null }),
  };
}

export function settingsChange(
  { kind, before, after, places }: AuditContent,
  timeZone: string,
): { before: string; after: string } | undefined {
  if (!before && !after) return undefined;
  const inBase = places[0]?.kind === "base";
  const words = (state: Record<string, unknown> | null) =>
    Object.entries(state ?? {})
      .map(([key, value]) => {
        const [name, format] = Object.hasOwn(WORDS, key)
          ? WORDS[key]!
          : [key, () => undefined];
        return `${name}: ${format(value, inBase, timeZone) ?? readable(value)}`;
      })
      .join("\n") || "Nichts";
  return kind === "token"
    ? {
        before: words(completed(before, after)),
        after: words(completed(after, before)),
      }
    : { before: words(before), after: words(after) };
}
