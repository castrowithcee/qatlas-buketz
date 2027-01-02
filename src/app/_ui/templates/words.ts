import {
  ACTION_LABELS,
  TRIGGER_LABELS,
} from "@/app/(app)/workspaces/[id]/projekte/[projectId]/einstellungen/regeln/labels";
import { TRIGGER_LABELS as BASE_TRIGGER_LABELS } from "@/app/(app)/workspaces/[id]/bases/[baseId]/regeln/labels";
import type { AppBlock } from "@/lib/apps/format";
import type { HiddenParts } from "@/lib/templates";
import {
  TEMPLATE_MAX_ENTRIES,
  type Omitted,
  type TemplateKind,
  type TemplatePart,
} from "@/lib/templates/rules";

/** What is said about a template of each kind. A new kind of template adds its row. */
export const TEMPLATE_WORDS: Record<
  TemplateKind,
  {
    one: string;
    /** At the beginning of a sentence. */
    original: string;
    make: string;
    /** How to save one, for where there is none yet. */
    howTo: string;
    /** What can be left out when one is saved. */
    parts: TemplatePart[];
    /** What never comes along. */
    without: string;
  }
> = {
  page: {
    one: "Seite",
    parts: [],
    without: "Personen, Datumsfelder und Kommentare kommen nicht mit.",
    original: "Diese Seite",
    make: "Seite aus Vorlage",
    howTo: "Speichere eine Seite über ihr Menü mit „Als Vorlage speichern“.",
  },
  board: {
    one: "Board",
    parts: [],
    without: "Personen, Datumsfelder und Kommentare kommen nicht mit.",
    original: "Dieses Board",
    make: "Board aus Vorlage",
    howTo: "Speichere ein Board über sein Menü mit „Als Vorlage speichern“.",
  },
  project: {
    one: "Projekt",
    parts: ["tasks", "pages", "boards", "files"],
    without: "Personen, Rechte, Termine und Kommentare kommen nicht mit.",
    original: "Dieses Projekt",
    make: "Projekt aus Vorlage",
    howTo: "Speichere ein Projekt über sein Menü mit „Als Vorlage speichern“.",
  },
  teamspace: {
    one: "Teamspace",
    parts: ["pages", "boards", "files"],
    without: "Personen, Rechte, Termine und Kommentare kommen nicht mit.",
    original: "Dieser Teamspace",
    make: "Teamspace aus Vorlage",
    howTo:
      "Speichere einen Teamspace über sein Menü mit „Als Vorlage speichern“.",
  },
  base: {
    one: "Base",
    parts: [],
    without:
      "Personen, Rechte, Termine und Kommentare kommen nicht mit. Regeln kommen ausgeschaltet mit, Apps als unveröffentlichter Entwurf.",
    original: "Diese Base",
    make: "Base aus Vorlage",
    howTo: "Speichere eine Base über ihr Menü mit „Als Vorlage speichern“.",
  },
};

/** Said before the entries of a base are taken along. */
export const ENTRIES_HINT = `Alle Mitglieder des Workspace außer Gästen sehen dann die Einträge samt Beschreibungen und Dateien. Sie enthalten womöglich Kundendaten. Felder für Person und Datum bleiben leer. Höchstens ${TEMPLATE_MAX_ENTRIES.toLocaleString("de-DE")} Einträge je Tabelle.`;

export const counted = (count: number, one: string, many: string) =>
  `${count.toLocaleString("de-DE")} ${count === 1 ? one : many}`;

export const SAVE_TEMPLATE = {
  id: "save-template",
  label: "Als Vorlage speichern",
  icon: "template" as const,
};

export const PART_WORDS: Record<TemplatePart, string> = {
  tasks: "Aufgaben",
  pages: "Seiten",
  boards: "Boards",
  files: "Dateien",
};

const OMITTED_WORDS: Record<Omitted["kind"], string> = {
  status: "Status",
  label: "Etikett",
  task_type: "Aufgabentyp",
  field: "Feld",
  option: "Option",
  view: "Ansicht",
  rule: "Regel",
  workflow: "Workflow",
  workflow_draft: "Unveröffentlichte Änderungen am Workflow",
  instructions: "Anweisungen",
  field_as_text: "Feld",
  app: "App",
  app_page: "Seite einer App",
  app_block: "Baustein einer App",
};

const BLOCK_WORDS: Record<AppBlock["type"], string> = {
  text: "Text",
  field: "Feld",
  linked: "Verknüpfte Einträge",
  view: "Ansicht",
  form: "Formular",
  button: "Knopf",
};
/** The server ends it with the type of the block. */
const blockWords = (name: string) =>
  name.replace(
    /[a-z]+$/,
    (type) => BLOCK_WORDS[type as AppBlock["type"]] ?? type,
  );

/** A rule has no name, so the server names its trigger and its action. */
function ruleWords(name: string) {
  const [trigger = "", action = ""] = name.split(", ");
  const known: Record<string, string> = {
    ...{ ...TRIGGER_LABELS, ...ACTION_LABELS },
    ...BASE_TRIGGER_LABELS,
  };
  return `${known[trigger] ?? trigger}, ${known[action] ?? action}`;
}

const workflowWords = (name: string) => name || "ohne Namen";

/** Where the name of what is missing is more than a name. */
const WORDS_OF: Partial<Record<Omitted["kind"], (name: string) => string>> = {
  rule: ruleWords,
  workflow: workflowWords,
  workflow_draft: workflowWords,
  app_block: blockWords,
};

/** Empty when nothing was left out. */
export function omittedText(omitted: Omitted[]): string {
  const told = (some: Omitted[]) =>
    some
      .map(
        ({ kind, name }) =>
          `${OMITTED_WORDS[kind]} „${WORDS_OF[kind]?.(name) ?? name}“`,
      )
      .join(", ");
  const [asText, gone] = [true, false].map((isText) =>
    omitted.filter(({ kind }) => (kind === "field_as_text") === isText),
  );
  return [
    asText!.length > 0 && `Nur als Text übernommen: ${told(asText!)}.`,
    gone!.length > 0 && `Ausgelassen: ${told(gone!)}.`,
  ]
    .filter(Boolean)
    .join(" ");
}

/** What did not come into a saved template. Empty when all of it did. */
export function savedWithoutText(
  hidden: HiddenParts,
  omitted: Omitted[],
): string {
  const counted = (
    [
      [hidden.subtasks, "Unteraufgabe", "Unteraufgaben"],
      [hidden.parents, "übergeordnete Aufgabe", "übergeordnete Aufgaben"],
      [hidden.dependencies, "Abhängigkeit", "Abhängigkeiten"],
    ] as const
  ).flatMap(([count, one, many]) =>
    count ? [`${count} ${count === 1 ? one : many}`] : [],
  );
  return [
    counted.length
      ? `Nicht mitgekommen, weil du sie nicht siehst: ${counted.join(", ")}.`
      : "",
    omittedText(omitted),
  ]
    .filter(Boolean)
    .join(" ");
}
