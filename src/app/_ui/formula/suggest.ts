import type { EditorState } from "@tiptap/pm/state";
import type { EditorView } from "@tiptap/pm/view";
import {
  FORMULA_FUNCTIONS,
  type FormulaField,
  type FormulaFunction,
  type FormulaPlace,
} from "@/lib/formulas";
import { tokenize } from "@/lib/formulas/lexer";
import { MAX_PATH_STEPS } from "@/lib/formulas/limits";
import { BASE_FIELD_TYPE_LABELS } from "../field-type-labels";
import type { IconName } from "../icons";
import { TYPE_ICONS } from "./chip";
import { spanAtText, storedPath, toText, type FieldPath } from "./document";
import { cursorIn, insertField, insertFunction, insertText } from "./insert";
import { formulaState } from "./state";

/** Everything that can be put into a formula, and which of it fits where somebody writes. */

export type Choice = {
  /** Stays the same one while the formula changes. */
  key: string;
  label: string;
  detail: string;
  icon: IconName;
} & (
  | { kind: "field"; path: FieldPath; field: FormulaField }
  | { kind: "function"; definition: FormulaFunction }
  | { kind: "variable" }
);
type FieldChoice = Choice & { kind: "field" };

const fieldType = ({ type, format }: FormulaField) =>
  type === "formula"
    ? "Formel"
    : format?.kind === "currency"
      ? "Betrag"
      : format?.kind === "percent"
        ? "Prozent"
        : BASE_FIELD_TYPE_LABELS[type];

const isPresent = ({ state }: FormulaField) =>
  (state ?? "present") === "present";

const fieldChoice = (fields: FormulaField[]): FieldChoice => {
  const field = fields.at(-1)!;
  const path = fields.map(({ id }) => id);
  return {
    kind: "field",
    key: storedPath(path),
    label: fields.map(({ name }) => name).join("."),
    detail: fieldType(field),
    icon: fields.length > 1 ? "link" : TYPE_ICONS[field.type],
    path,
    field,
  };
};

const functionChoice = (
  definition: FormulaFunction,
  word = definition.keywords[0] ?? "",
): Choice => ({
  kind: "function",
  key: definition.name,
  label: definition.name,
  detail: word,
  icon: "function",
  definition,
});

const variableChoice = (name: string): Choice => ({
  kind: "variable",
  key: `@${name.toLowerCase()}`,
  label: name,
  detail: "Variable",
  icon: "variable",
});

/** The table of the entries that a field links to, null without one that can be seen. */
const tableBehind = (field: FormulaField | undefined) =>
  field?.type === "link" && field.link?.kind === "entry"
    ? (field.link.target?.tableId ?? null)
    : null;

/**
 * Also those that share their name with another one, which the schema does not find by it. Formulas read
 * no files.
 */
const fieldsOf = (
  { schema }: FormulaPlace,
  tableId: string | null,
  ownId: string | null,
) =>
  tableId === null
    ? []
    : schema
        .fields(tableId)
        .filter(
          ({ id, type }) =>
            id !== ownId && type !== "file" && type !== "button",
        );

/** The fields of the entry, or of the one that `through` leads to, and those one link further. */
function fieldChoices(
  place: FormulaPlace,
  ownId: string | null,
  through: FormulaField[] = [],
) {
  const tableId =
    through.length > 0 ? tableBehind(through.at(-1)) : place.tableId;
  const near =
    through.length < MAX_PATH_STEPS
      ? fieldsOf(place, tableId, ownId).map((field) => [...through, field])
      : [];
  const far = near.flatMap((fields) =>
    fields.length < MAX_PATH_STEPS
      ? fieldsOf(place, tableBehind(fields.at(-1)), ownId).map((field) => [
          ...fields,
          field,
        ])
      : [],
  );
  return { near: near.map(fieldChoice), far: far.map(fieldChoice) };
}

/** Without case, accents and what stands between words, each with a space in front. */
const loose = (text: string) =>
  ` ${text
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/ß/g, "ss")
    .replace(/[\s._-]+/g, " ")}`;

const FUNCTIONS = FORMULA_FUNCTIONS.map((definition) => ({
  definition,
  name: loose(definition.name),
  words: definition.keywords.map((word) => ({ word, text: loose(word) })),
}));

/** How well a name fits, 0 best. Null when it does not. */
function fit(name: string, query: string): number | null {
  if (name === query) return 0;
  if (name.startsWith(query)) return 1;
  if (name.includes(query)) return 2;
  return query.length > 2 && name.includes(query.slice(1)) ? 4 : null;
}

type Found = { choice: Choice; score: number };

const named = (choices: Choice[], query: string, from = 0): Found[] =>
  choices.flatMap((choice) => {
    const score = fit(loose(choice.label.slice(from)), query);
    return score === null ? [] : [{ choice, score }];
  });

const functionsFor = (query: string): Found[] =>
  FUNCTIONS.flatMap(({ definition, name, words }) => {
    const score = fit(name, query);
    if (score !== null && score < 3) {
      return [{ choice: functionChoice(definition), score }];
    }
    const word = words.find(({ text }) => text.includes(query))?.word;
    if (word !== undefined) {
      return [{ choice: functionChoice(definition, word), score: 3 }];
    }
    return score === null
      ? []
      : [{ choice: functionChoice(definition), score }];
  });

/** The names that LET has given where the cursor is, the nearest first. */
export function scopeAt(
  text: string,
  at: number,
): {
  variables: string[];
  /** Whether the first of the names is being written. */
  isNaming: boolean;
} {
  const tokens = tokenize(text).filter(({ kind }) => kind !== "space");
  const open: {
    isLet: boolean;
    commas: number;
    next: string | null;
    names: string[];
  }[] = [];
  for (const [index, token] of tokens.entries()) {
    if (token.start >= at) break;
    const before = tokens[index - 1];
    const call = open.at(-1);
    if (token.kind === "open") {
      const isLet = before?.kind === "name" && /^let$/i.test(before.name);
      open.push({ isLet, commas: 0, next: null, names: [] });
    } else if (token.kind === "close") {
      open.pop();
    } else if (token.kind === "comma" && call) {
      if (call.commas % 2 === 0) {
        const isAlone = /^(open|comma)$/.test(tokens[index - 2]?.kind ?? "");
        call.next = isAlone && before?.kind === "name" ? before.name : null;
      } else if (call.isLet && call.next) {
        call.names.unshift(call.next);
      }
      call.commas++;
    }
  }
  const names = open.reverse().flatMap((call) => call.names);
  return {
    variables: [...new Map(names.map((it) => [it.toLowerCase(), it])).values()],
    isNaming: open[0]?.isLet === true && open[0].commas === 0,
  };
}

const BRACED = /\{([^{}\n]*)$/;
const WORD = /[\p{L}_][\p{L}\p{M}\p{N}_]*(?:\.[\p{L}\p{M}\p{N}_]*)*$/u;
const MAX_CHOICES = 50;

/** What fits to what was written in front of the cursor. Null when there is nothing. */
export function suggestionsAt(
  state: EditorState,
  ownId: string | null,
): {
  choices: Choice[];
  /** How much in front of the cursor a choice takes the place of. */
  replace: number;
} | null {
  const cursor = cursorIn(state);
  if (!cursor || cursor.isInText) return null;
  const { at, before } = cursor;
  const { place, written } = formulaState(state).analysis;
  const { schema } = place;
  const braced = BRACED.exec(before);
  const word = braced ?? WORD.exec(before);
  const start = word?.index ?? at;

  // A chip with a dot behind it goes on with the entry that it leads to.
  let through: FormulaField[] = [];
  let replace = at - start;
  if (before[start - 1] === ".") {
    const chip = spanAtText(written, Math.max(0, start - 2));
    if (!chip.path || chip.end !== start - 1) return null;
    through = chip.path.flatMap((id) => schema.field(id) ?? []);
    if (through.length < chip.path.length || !tableBehind(through.at(-1))) {
      return null;
    }
    replace += 2;
  } else if (!word) return null;

  const token = braced && tokenize(`${braced[0]}}`)[0]!;
  if (token && token.kind !== "field") return null;
  const parts = token
    ? token.parts
    : (word?.[0] ?? "").split(".").map((name) => ({ name }));
  const nameOf = (part: (typeof parts)[number]) =>
    "name" in part ? part.name : "";
  let query = parts.map(nameOf).join(".");
  if (parts.length > 1) {
    const tableId = tableBehind(through.at(-1)) ?? place.tableId;
    const found = schema.resolve(tableId, parts.slice(0, -1));
    if (Array.isArray(found) && tableBehind(found.at(-1))) {
      through = [...through, ...found];
      query = nameOf(parts.at(-1)!);
    }
  }

  const { near, far } = fieldChoices(place, ownId, through);
  const isPath = through.length > 0;
  const from = through.reduce((sum, { name }) => sum + name.length + 1, 0);
  const searched = loose(query);
  const isFieldOnly = braced !== null || isPath;
  const { variables, isNaming } = scopeAt(before, at);
  if (isNaming && !isFieldOnly) return null;
  const others = variables
    .map(variableChoice)
    .filter(({ label }) => label.toLowerCase() !== query.toLowerCase());
  const found = [
    ...(isFieldOnly ? [] : named(others, searched)),
    ...named(near, searched, from),
    ...(isFieldOnly ? [] : functionsFor(searched)),
    ...(isPath && query === "" ? [] : named(far, searched, from)),
  ];
  const choices = found
    .sort((a, b) => a.score - b.score)
    .slice(0, MAX_CHOICES)
    .map(({ choice }) => choice);
  return choices.length > 0 ? { choices, replace } : null;
}

export type ChoiceGroup = { name: string; choices: Choice[] };

const FUNCTION_GROUPS = [
  "Logik",
  "Text",
  "Zahl",
  "Datum",
  "Listen",
  "Variablen",
] as const;

/** Everything there is, in groups, as far as it fits to what is searched for. */
export function choiceGroups(
  place: FormulaPlace,
  ownId: string | null,
  variables: string[],
  search: string,
): {
  fields: ChoiceGroup[];
  functions: ChoiceGroup[];
  /** What fits best, null without a search. */
  best: string | null;
} {
  const query = loose(search.trim());
  const all: Found[] = [];
  const group = (name: string, found: Found[]): ChoiceGroup => {
    all.push(...found);
    return { name, choices: found.map(({ choice }) => choice) };
  };
  const { near, far } = fieldChoices(place, ownId);
  const links = near.filter(({ field }) => tableBehind(field));
  const fields = [
    group("Felder", named(near, query)),
    ...links.map((link) => {
      const behind = far.filter(({ path }) => path[0] === link.field.id);
      const found = named(behind, query).map(({ choice, score }) => ({
        choice: { ...choice, label: choice.label.slice(link.label.length + 1) },
        score,
      }));
      return group(`Über ${link.label}`, found);
    }),
  ];
  const found = functionsFor(query);
  const functions = FUNCTION_GROUPS.map((name) => {
    const isWanted = query !== " " && loose(name).startsWith(query);
    const of = isWanted
      ? FUNCTIONS.map(({ definition }) => ({
          choice: functionChoice(definition),
          score: 3,
        }))
      : found;
    return group(name, [
      ...(name === "Variablen"
        ? named(variables.map(variableChoice), query)
        : []),
      ...of.filter(
        ({ choice }) =>
          choice.kind === "function" && choice.definition.group === name,
      ),
    ]);
  });
  const best =
    query === " "
      ? undefined
      : all.reduce<Found | undefined>(
          (best, it) => (best && best.score <= it.score ? best : it),
          undefined,
        );
  const isFilled = ({ choices }: ChoiceGroup) => choices.length > 0;
  return {
    fields: fields.filter(isFilled),
    functions: functions.filter(isFilled),
    best: best?.choice.key ?? null,
  };
}

/** What stands at the cursor, or the function whose brackets are around it. */
export function choiceAt(state: EditorState): Choice | null {
  const { written, pieces, place } = formulaState(state).analysis;
  const at = toText(written, state.selection.head);
  const calls: (string | null)[] = [];
  let before: string | null = null;
  let closed: string | null = null;
  for (const piece of pieces) {
    if (piece.start > at) break;
    const isNear = piece.end >= at;
    if (piece.kind === "function") {
      before = piece.known ? piece.name.toUpperCase() : null;
      if (isNear && before) return functionNamed(before);
    } else if (piece.kind === "field" && isNear && piece.path.length > 0) {
      const fields = piece.path.flatMap(
        ({ fieldId }) => place.schema.field(fieldId) ?? [],
      );
      if (fields.length === piece.path.length && fields.every(isPresent)) {
        return fieldChoice(fields);
      }
    } else if (piece.kind === "variable" && isNear) {
      return variableChoice(written.text.slice(piece.start, piece.end));
    } else if (piece.kind === "bracket" && piece.start < at) {
      if (written.text[piece.start] === "(") calls.push(before);
      else {
        const call = calls.pop() ?? null;
        if (isNear) closed = call;
      }
    }
    if (piece.kind !== "space" && piece.kind !== "function") before = null;
  }
  const around = closed ?? calls.findLast((name) => name !== null);
  return around ? functionNamed(around) : null;
}

const functionNamed = (name: string) => {
  const definition = FORMULA_FUNCTIONS.find((it) => it.name === name);
  return definition ? functionChoice(definition) : null;
};

export function insertChoice(view: EditorView, choice: Choice, replace = 0) {
  if (choice.kind === "field") insertField(view, choice.path, { replace });
  else if (choice.kind === "variable") {
    insertText(view, choice.label, { replace });
  } else insertFunction(view, choice.definition.name, { replace });
}
