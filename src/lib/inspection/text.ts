import type { CopyOmission } from "./copy-content";
import type { Inspection } from "./index";
import type { InspectionEndReason, InspectionLogEntry } from "./log";
import type { InspectedKind, InspectionRule } from "./rules";
import type { InspectionSettings } from "./settings";

/** What people read about inspections. Without server code, so client components can use it too. */

const dayText = (at: string, timeZone: string) =>
  new Intl.DateTimeFormat("de-DE", { dateStyle: "medium", timeZone }).format(
    new Date(at),
  );

export const untilText = (endsAt: string | null, timeZone: string) =>
  endsAt ? `bis ${dayText(endsAt, timeZone)}` : "bis auf Widerruf";

const upper = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

/** memberName: null for the own area of whoever reads it. */
const areaOf = (memberName: string | null) =>
  memberName === null
    ? "deinen persönlichen Bereich"
    : `den persönlichen Bereich von ${memberName}`;

export const RULE_LABELS: Record<InspectionRule, string> = {
  access: "Zugriff bei Ausfall",
  second_person: "Zweite Person muss zustimmen",
  notify: "Mitglied benachrichtigen",
  keep_months: "Protokoll aufbewahren",
};
export const RULE_VALUES: Record<InspectionRule, Record<string, string>> = {
  access: { off: "Aus", reason: "Mit Begründung" },
  second_person: { on: "Ja", off: "Nein" },
  notify: { now: "Sofort", after_end: "Nach dem Ende" },
  keep_months: {
    "12": "12 Monate",
    "24": "24 Monate",
    "36": "36 Monate",
    unlimited: "Ohne Grenze",
  },
};

// The log ------------------------------------------------------------------------------------------

/** After "hat" and before "geöffnet" or "kopiert", with the title for whoever sees it. */
function objectText(
  { kind, title }: NonNullable<InspectionLogEntry["object"]>,
  from: string,
): string {
  const named = (known: string, unknown: string) =>
    title === null ? unknown : `${known} „${title}“`;
  const names: Record<Exclude<InspectedKind, "area">, string> = {
    project: named("das Projekt", "ein Projekt"),
    page: named("die Seite", "eine Seite"),
    task: named("die Aufgabe", "eine Aufgabe"),
    board: named("das Board", "ein Board"),
    file: named("die Datei", "eine Datei"),
    base: named("die Base", "eine Base"),
    base_table: named("die Tabelle", "eine Tabelle"),
    base_entry: named("den Eintrag", "einen Eintrag"),
  };
  return kind === "area" ? `die Übersicht ${from}` : `${names[kind]} ${from}`;
}

const END_REASONS: Record<
  Exclude<InspectionEndReason, "by_account" | "by_other">,
  string
> = {
  expired: "Die vereinbarte Zeit ist abgelaufen",
  setting_off: "Der Workspace hat den Zugriff ausgeschaltet",
  area_gone: "Den Bereich gibt es nicht mehr",
  membership_ended: "Die Mitgliedschaft im Workspace ist beendet",
  right_lost: "Das Recht dazu wurde entzogen",
  instance_admin: "Wer die Instanz betreibt, hat keinen Zugriff",
  account_locked: "Das Konto wurde gesperrt",
};

const DEPARTURE_LABEL = "Bereich nach dem Ausscheiden behalten";

/** What happens to the area of a former member. Follows a name only when somebody of the workspace did it. */
function departureText(
  { kind, account, member, appliesAt }: InspectionLogEntry,
  mine: boolean,
  timeZone: string,
): string {
  const name = member!.name;
  const whose = mine
    ? "Dein persönlicher Bereich"
    : `Der persönliche Bereich von ${name}`;
  const day = appliesAt && dayText(appliesAt, timeZone);
  switch (kind) {
    case "departed": {
      const deletion = `${whose} wird am ${day} gelöscht`;
      if (account && account.id !== member!.id) {
        return `hat ${mine ? "dich" : name} aus dem Workspace entfernt. ${deletion}`;
      }
      return account
        ? `hat den Workspace verlassen. ${deletion}`
        : `${mine ? "Du gehörst" : `${name} gehört`} nicht mehr zum Workspace. ${deletion}`;
    }
    case "departure_extended":
      return `hat die Frist für ${areaOf(mine ? null : name)} verlängert. Er wird am ${day} gelöscht`;
    case "deletion_announced":
      return `${whose} wird am ${day} gelöscht. Die Owner haben einen Hinweis bekommen`;
    case "returned":
      return mine
        ? "Du bist zurück im Workspace und hast deinen persönlichen Bereich wieder"
        : `${name} ist zurück im Workspace und hat den persönlichen Bereich wieder`;
    default:
      return `${whose} wurde endgültig gelöscht`;
  }
}

function ruleText(
  { kind, rule, oldValue, newValue, appliesAt }: InspectionLogEntry,
  isNamed: boolean,
  timeZone: string,
): string {
  if (rule === "notice" || !rule) {
    return "hat den eigenen Hinweis des Workspace geändert";
  }
  if (rule === "departure_days") {
    return `hat „${DEPARTURE_LABEL}“ geändert: „${newValue} Tage“ statt „${oldValue} Tage“`;
  }
  const value = (key: string | null) => `„${RULE_VALUES[rule][key ?? ""]}“`;
  const label = `„${RULE_LABELS[rule]}“`;
  if (kind === "rule_kept") {
    return `hat zurückgenommen, was für ${label} vorgemerkt war: Es bleibt bei ${value(newValue)}`;
  }
  const change = `${value(newValue)} statt ${value(oldValue)}`;
  if (kind === "rule_changed") return `hat ${label} geändert: ${change}`;
  const from = dayText(appliesAt!, timeZone);
  return isNamed
    ? `hat ${label} gelockert, ab ${from}: ${change}`
    : `Ab ${from} gilt für ${label}: ${change}`;
}

/** Follows the name of who acted, and stands alone when there is nobody. mine: for the member itself. */
export function logText(
  entry: InspectionLogEntry,
  { mine, timeZone }: { mine: boolean; timeZone: string },
): string {
  const { kind, account, inspection, object, target, endReason } = entry;
  if (entry.member) return departureText(entry, mine, timeZone);
  if (!inspection) return ruleText(entry, account !== null, timeZone);
  const area = areaOf(mine ? null : inspection.member.name);
  const from = mine
    ? "aus deinem persönlichen Bereich"
    : `aus dem persönlichen Bereich von ${inspection.member.name}`;
  const how = `${untilText(inspection.endsAt, timeZone)}. Begründung: ${inspection.reason}`;
  switch (kind) {
    case "requested":
      return `hat um Zustimmung zum Zugriff auf ${area} gebeten, ${how}`;
    case "approved":
      return `hat dem Zugriff von ${inspection.account.name} auf ${area} zugestimmt`;
    case "declined":
      return `hat den Zugriff von ${inspection.account.name} auf ${area} abgelehnt`;
    case "withdrawn":
      return `hat die Anfrage zum Zugriff auf ${area} zurückgezogen`;
    case "opened":
      return `hat ${area} geöffnet, ${how}`;
    case "object_opened":
      return `hat ${objectText(object!, from)} geöffnet`;
    case "copied":
      return `hat ${objectText(object!, from)} ${target?.name ? `nach „${target.name}“` : "ins Team"} kopiert`;
    case "ended":
      return endReason === "by_account"
        ? `hat den Zugriff auf ${area} beendet`
        : endReason === "by_other"
          ? `hat den Zugriff von ${inspection.account.name} auf ${area} beendet`
          : `Der Zugriff von ${inspection.account.name} auf ${area} ist zu Ende. ${END_REASONS[endReason as keyof typeof END_REASONS]}`;
    default:
      return ruleText(entry, account !== null, timeZone);
  }
}

// What is running ----------------------------------------------------------------------------------

export type InspectionBar = {
  id: string;
  isWaiting: boolean;
  title: string;
  detail: string;
  /** The own open one can be looked at. */
  isOwnOpen: boolean;
  actions: ("end" | "withdraw" | "agree" | "decline")[];
};

export function barOf(
  { id, state, member, account, approver, reason, ...rest }: Inspection,
  { accountId, timeZone }: { accountId: string; timeZone: string },
): InspectionBar {
  const { endsAt, own, canAnswer } = rest;
  const name = (person: Inspection["member"]) =>
    person?.name ?? "Gelöschtes Konto";
  const area = areaOf(member?.id === accountId ? null : name(member));
  const until = untilText(endsAt, timeZone);
  if (state === "open") {
    return {
      id,
      isWaiting: false,
      title: own
        ? `Zugriff auf ${area}`
        : `${name(account)} hat Zugriff auf ${area}`,
      detail: `${upper(until)}. ${reason}`,
      isOwnOpen: own,
      actions: ["end"],
    };
  }
  const from = approver ? `von ${approver.name}` : "einer zweiten Person";
  return {
    id,
    isWaiting: true,
    title: own
      ? `Wartet auf Zustimmung ${from}`
      : canAnswer
        ? `${name(account)} bittet um deine Zustimmung`
        : `${name(account)} wartet auf Zustimmung ${from}`,
    detail: `Zugriff auf ${area}, ${until}. ${reason}`,
    isOwnOpen: false,
    actions: own ? ["withdraw"] : canAnswer ? ["agree", "decline"] : [],
  };
}

// What counts ----------------------------------------------------------------------------------------

export const keptText = (months: string) =>
  months === "unlimited" ? "ohne Grenze" : `${months} Monate lang`;

/**
 * What the members read about the rules, one sentence each. Neutral, as whoever runs the workspace
 * decides about them. ownerName: null for the owner of the area.
 */
export function ruleSentences(
  { rules, waiting }: InspectionSettings,
  {
    workspaceName,
    ownerName,
    timeZone,
  }: { workspaceName: string; ownerName: string | null; timeZone: string },
): string[] {
  const next = (rule: InspectionRule) =>
    waiting.find((one) => one.rule === rule);
  const day = (at: string) => dayText(at, timeZone);
  const who = ownerName ?? "Du";
  const hears = ownerName === null ? "erfährst" : "erfährt";
  const sees =
    ownerName === null
      ? "Nur du und wen du einlädst."
      : `Nur ${ownerName} und wen ${ownerName} einlädt.`;
  const access = next("access");
  if (rules.access === "off" && !access) return [sees];

  const second =
    rules.second_person === "on" ? " und Zustimmung einer zweiten Person" : "";
  const possible = `${workspaceName} den Bereich mit Begründung${second} öffnen.`;
  const told =
    rules.notify === "now"
      ? `${who} ${hears} davon.`
      : `${who} ${hears} davon, sobald der Zugriff endet, spätestens nach 30 Tagen.`;
  const later = {
    second_person: () =>
      "braucht es dafür keine Zustimmung einer zweiten Person mehr",
    notify: () =>
      `${hears} ${ownerName ?? "du"} davon erst, wenn der Zugriff endet, spätestens nach 30 Tagen`,
    keep_months: (value: string) =>
      `wird das Protokoll nur noch ${keptText(value)} aufbewahrt`,
  };
  return [
    sees,
    `${access ? `Ab ${day(access.appliesAt)} kann bei einem Ausfall` : "Bei einem Ausfall kann"} ${possible} ${told}`,
    `Jeder Zugriff steht im Protokoll, das ${keptText(rules.keep_months)} aufbewahrt wird.`,
    ...(["second_person", "notify", "keep_months"] as const).flatMap((rule) => {
      const change = next(rule);
      return change
        ? `Ab ${day(change.appliesAt)} ${later[rule](change.value)}.`
        : [];
    }),
  ];
}

// Copies ---------------------------------------------------------------------------------------------

const OMISSIONS: Record<CopyOmission, string> = {
  links: "Links auf Inhalte, die das Team nicht sieht",
  mentions: "Erwähnungen",
  files: "gesperrte oder fehlende Dateien",
  subpages: "Unterseiten",
  symbol: "das Symbol",
  comments: "Kommentare",
  attachments: "Anhänge",
  fields: "eigene Felder",
  labels: "Etiketten",
  type: "der Typ",
  assignee: "die Zuständigkeit",
  agent: "der Agent",
  milestone: "die Markierung als Meilenstein",
  relations: "Verknüpfungen mit anderen Aufgaben",
  people: "Personen, die nicht mehr zum Workspace gehören",
  values: "einzelne Werte, die in kein Feld passen",
  defaults: "Pflichtfelder und Standardwerte",
  links_as_text: "Verknüpfungen, ihre Namen stehen als Text da",
  results:
    "Formeln und Werte aus Verknüpfungen, ihre Ergebnisse stehen fest da",
  calculations: "Ergebnisse von Formeln, deren Berechnung zu lange dauert",
};

/** Null when all of it came along. */
export function omittedText(omitted: readonly CopyOmission[]): string | null {
  if (omitted.length === 0) return null;
  const names = [...new Set(omitted)].map((one) => OMISSIONS[one]);
  return `Nicht mitkopiert: ${new Intl.ListFormat("de-DE").format(names)}.`;
}
