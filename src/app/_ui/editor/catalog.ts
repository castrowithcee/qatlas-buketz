/** All blocks that can be inserted, for every menu that offers them. */

import {
  CALLOUT_LABELS,
  OFFERED_CALLOUT_KINDS,
} from "@/lib/pages/format/types";
import type { IconName } from "../icons";
import { selectedBlocks, type FindBlocks } from "./block-range";
import {
  openAppPicker,
  openBasePicker,
  openBoardPicker,
  openChartPicker,
  openButtonPicker,
  openFigurePicker,
  openFormPicker,
  openNewBase,
} from "./boards/open";
import type { Change } from "./change";
import type { Schema } from "@tiptap/pm/model";
import { convertBlocks, hasBlock, type Target } from "./convert";
import { CALLOUT_ICONS } from "./callout-icons";
import { openFilePicker } from "./files/open";
import { insertBlock } from "./insert";
import { startReference } from "./reference";

export type CatalogBlock = {
  id: string;
  label: string;
  /** What else somebody may look for, in lower case. */
  words: string[];
  icon: IconName;
  target: Target;
  /** A new one at the cursor. */
  insert: Change;
  /** What is there already becomes such a block. Missing where a block holds nothing. */
  convert?: (find?: FindBlocks) => Change;
};

const block = (
  id: string,
  label: string,
  icon: IconName,
  target: Target,
  ...words: string[]
): CatalogBlock => ({
  id,
  label,
  words,
  icon,
  target,
  insert: insertBlock(target),
  ...(target.type !== "horizontalRule" && {
    convert: (find = selectedBlocks) => convertBlocks(target, find),
  }),
});

const heading = (level: number, ...words: string[]) =>
  block(
    `heading${level}`,
    `Überschrift ${level}`,
    "heading",
    { type: "heading", attrs: { level } },
    `h${level}`,
    `ueberschrift ${level}`,
    `heading ${level}`,
    ...words,
  );

const CALLOUT_WORDS = {
  note: ["info", "notiz"],
  success: ["erfolg", "ok", "bestaetigung"],
  warning: ["achtung"],
  danger: ["gefahr", "fehler"],
};

export const CATALOG: CatalogBlock[] = [
  block("paragraph", "Absatz", "text", { type: "paragraph" }, "text", "p"),
  heading(1, "titel"),
  heading(2),
  heading(3),
  heading(4),
  heading(5),
  heading(6),
  block(
    "bulletList",
    "Aufzählung",
    "bullets",
    { type: "bulletList" },
    "aufzaehlung",
    "liste",
    "punkte",
    "bullet",
    "ul",
  ),
  block(
    "orderedList",
    "Nummerierte Liste",
    "numbers",
    { type: "orderedList" },
    "liste",
    "nummern",
    "zahlen",
    "ol",
  ),
  block(
    "taskList",
    "Checkliste",
    "tasks",
    { type: "taskList" },
    "liste",
    "aufgaben",
    "todo",
    "haken",
    "abhaken",
  ),
  block(
    "blockquote",
    "Zitat",
    "quote",
    { type: "blockquote" },
    "quote",
    "zitieren",
  ),
  block(
    "codeBlock",
    "Code",
    "code",
    { type: "codeBlock" },
    "quelltext",
    "programm",
    "codeblock",
  ),
  block("table", "Tabelle", "table", { type: "table" }, "table", "zeilen"),
  {
    id: "file",
    label: "Datei anfügen",
    words: ["bild", "foto", "anhang", "hochladen", "upload"],
    icon: "file",
    target: { type: "file" },
    insert: openFilePicker,
  },
  {
    id: "board",
    label: "Board",
    words: ["zeichnung", "skizze", "diagramm", "whiteboard", "einbetten"],
    icon: "layers",
    target: { type: "board" },
    insert: openBoardPicker,
  },
  {
    id: "base",
    label: "Base",
    words: ["datenbank", "einträge", "eintraege", "einbetten"],
    icon: "database",
    target: { type: "base" },
    insert: openBasePicker,
  },
  {
    id: "app",
    label: "App",
    words: ["portal", "anwendung", "einbetten"],
    icon: "appWindow",
    target: { type: "app" },
    insert: openAppPicker,
  },
  {
    id: "newBase",
    label: "Neue Base",
    words: ["datenbank", "base anlegen", "einträge", "eintraege"],
    icon: "database",
    target: { type: "base" },
    insert: openNewBase,
  },
  {
    id: "chart",
    label: "Diagramm",
    words: ["chart", "säulen", "saeulen", "balken", "kurve", "ring"],
    icon: "chartColumn",
    target: { type: "base" },
    insert: openChartPicker,
  },
  {
    id: "figure",
    label: "Kennzahl",
    words: ["zahl", "summe", "anzahl", "durchschnitt", "kpi"],
    icon: "hash",
    target: { type: "base" },
    insert: openFigurePicker,
  },
  {
    id: "form",
    label: "Formular",
    words: ["eintrag erfassen", "eingabe", "absenden"],
    icon: "edit",
    target: { type: "form" },
    insert: openFormPicker,
  },
  {
    id: "button",
    label: "Knopf",
    words: ["button", "regel", "auslösen", "ausloesen", "automatisierung"],
    icon: "button",
    target: { type: "button" },
    insert: openButtonPicker,
  },
  ...OFFERED_CALLOUT_KINDS.map((kind) =>
    block(
      `callout-${kind}`,
      CALLOUT_LABELS[kind],
      CALLOUT_ICONS[kind],
      { type: "callout", attrs: { kind } },
      "hinweis",
      "callout",
      "kasten",
      ...CALLOUT_WORDS[kind],
    ),
  ),
  block(
    "details",
    "Aufklappbarer Abschnitt",
    "details",
    { type: "details" },
    "details",
    "einklappen",
    "zuklappen",
    "toggle",
  ),
  block(
    "columns",
    "Spalten",
    "columns",
    { type: "columns" },
    "columns",
    "nebeneinander",
    "layout",
  ),
  block(
    "horizontalRule",
    "Trenner",
    "divider",
    { type: "horizontalRule" },
    "linie",
    "trennlinie",
    "hr",
    "divider",
  ),
  // Stands within a text, so nothing turns into one.
  {
    id: "reference",
    label: "Verweis",
    words: ["verweis", "link", "seite", "aufgabe", "projekt", "referenz"],
    icon: "link",
    target: { type: "reference" },
    insert: startReference,
  },
];

/** Those that the schema has. */
export const catalogOf = (schema: Schema): CatalogBlock[] =>
  CATALOG.filter(({ target }) => hasBlock(schema, target));

/** The blocks that fit to what was typed, the best first. */
export function searchCatalog(query: string): CatalogBlock[] {
  const text = query.trim().toLowerCase();
  const rank = ({ label, words }: CatalogBlock) => {
    const name = label.toLowerCase();
    if (name.startsWith(text)) return 0;
    if (words.some((word) => word.startsWith(text))) return 1;
    return name.includes(text) ? 2 : 3;
  };
  return CATALOG.map((it) => [it, rank(it)] as const)
    .filter(([, it]) => it < 3)
    .toSorted(([, a], [, b]) => a - b)
    .map(([it]) => it);
}
