import {
  Limit,
  type FormulaError,
  type FormulaErrorCode,
  type FormulaSuggestion,
  type Range,
} from "./errors";
import type { Binding, Expression, FieldUse, Items } from "./expression";
import type { Call, FunctionDefinition, Param } from "./functions/define";
import { findFunction, similarFunction } from "./functions";
import {
  escapeName,
  quoteText,
  tokenize,
  type NamePart,
  type Operator,
  type Token,
} from "./lexer";
import {
  MAX_ERRORS,
  MAX_FORMULA_LENGTH,
  MAX_PATH_STEPS,
  MAX_PATHS,
  MAX_STORED_LENGTH,
} from "./limits";
import { decimalComma, parse, type Node, type Step } from "./parser";
import { Run } from "./run";
import {
  hiddenField,
  typeOfField,
  type FormulaField,
  type FormulaSchema,
  type Unresolved,
} from "./schema";
import { mostSimilar } from "./similar";
import {
  BLANK,
  BOOLEAN,
  describeType,
  describeTypeFirst,
  divideFormats,
  isMoment,
  itemType,
  listOf,
  mergeFormats,
  NUMBER,
  TEXT,
  unify,
  UNKNOWN,
  type Format,
  type Type,
} from "./types";
import { fold, type Value } from "./values";

/** Finds out what the names in a formula mean and which types its parts have. */

/** What a stretch of the text means. */
export type Reference = Range &
  (
    | {
        kind: "field";
        /** One for every step. Empty when the name leads nowhere. */
        fields: FormulaField[];
        /** The ways over links to the entry of the first one. */
        paths: string[][];
        problem?: "missing" | "ambiguous";
      }
    | { kind: "variable" }
    | { kind: "boolean"; value: boolean }
  );

export type Checked = {
  tokens: Token[];
  /** Null when the formula cannot be read as a whole. */
  root: Expression | null;
  errors: FormulaError[];
  references: Reference[];
  uses: FieldUse[];
  crossesEntries: boolean;
  usesNow: boolean;
  usesTimeZone: boolean;
  writesNumbers: boolean;
};

type Scope = {
  names: string[];
  /** The same as they are compared. */
  folded: string[];
  binding: Binding;
  parent: Scope;
} | null;

const TRUTH = new Map([
  ["true", true],
  ["wahr", true],
  ["ja", true],
  ["false", false],
  ["falsch", false],
  ["nein", false],
]);

export function checkSource(
  source: string,
  schema: FormulaSchema,
  tableId: string,
  /** Whether it is the stored form, in which names without braces are never fields. */
  stored: boolean,
): Checked {
  const checker = new Checker(source, schema, tableId, stored);
  // Only its ids make a stored one longer than what was written.
  const isTooLong = (text: string) => text.length > MAX_FORMULA_LENGTH;
  if (
    isTooLong(source) &&
    (!stored ||
      source.length > MAX_STORED_LENGTH ||
      isTooLong(source.replace(/\{#[^}]*\}/g, "")))
  ) {
    checker.error(
      { start: MAX_FORMULA_LENGTH, end: source.length },
      "too_long",
      "Eine Formel hat höchstens 10.000 Zeichen",
    );
    return checker.result([], null);
  }
  // Neither can be stored, not even in a text.
  const broken = /\0|\p{Cs}/u.exec(source);
  if (broken) {
    checker.error(
      { start: broken.index, end: broken.index + 1 },
      "invalid_character",
      "Hier steht ein ungültiges Zeichen",
    );
  }
  const tokens = tokenize(source);
  const { node, errors } = parse(tokens);
  for (const error of errors) checker.add(error);
  return checker.result(tokens, node && checker.expression(node, null));
}

class Checker {
  private readonly errors: FormulaError[] = [];
  private readonly references: Reference[] = [];
  private readonly uses = new Map<string, FieldUse>();
  private crossesEntries = false;
  private usesNow = false;
  private usesTimeZone = false;
  private writesNumbers = false;
  /** What constant arguments cost to check. */
  private readonly run = new Run(0, "UTC");

  constructor(
    private readonly source: string,
    private readonly schema: FormulaSchema,
    private readonly tableId: string,
    private readonly stored: boolean,
  ) {}

  result(tokens: Token[], root: Expression | null): Checked {
    return {
      tokens,
      root,
      errors: this.errors.sort((a, b) => a.start - b.start),
      references: this.references,
      uses: [...this.uses.values()],
      crossesEntries: this.crossesEntries,
      usesNow: this.usesNow,
      usesTimeZone: this.usesTimeZone,
      writesNumbers: this.writesNumbers,
    };
  }

  add(error: FormulaError) {
    if (!this.isFull()) this.errors.push(error);
  }

  /** Whether there is no need to look for a suggestion any more. */
  private isFull = () => this.errors.length >= MAX_ERRORS;

  error(
    { start, end }: Range,
    code: FormulaErrorCode,
    message: string,
    suggestion?: FormulaSuggestion,
  ) {
    this.add({ code, start, end, message, ...(suggestion && { suggestion }) });
  }

  expression(node: Node, scope: Scope): Expression {
    const { start, end } = node;
    switch (node.kind) {
      case "number":
        return constant(node, NUMBER, node.value);
      case "text":
        // The empty text says that something is empty, also next to a number or a date.
        return node.value === ""
          ? constant(node, BLANK, null)
          : constant(node, TEXT, node.value);
      case "boolean":
        return constant(node, BOOLEAN, node.value);
      case "bad":
        return constant(node, UNKNOWN, null);
      case "name":
        return this.name(node, node.name, scope);
      case "field":
        return this.fields(null, this.tableId, node);
      case "path":
        return node.steps.reduce(
          (base, step) => this.step(base, step),
          this.expression(node.base, scope),
        );
      case "minus": {
        const operand = this.expression(node.operand, scope);
        const type = this.arithmetic("umkehren", operand.type, operand);
        return { kind: "minus", start, end, type, operand };
      }
      case "chain": {
        const first = this.expression(node.first, scope);
        let { type, end: leftEnd } = first;
        const rest = node.rest.map(({ operator, at, operand: right }) => {
          const operand = this.expression(right, scope);
          const left = type;
          type = this.operation(
            operator,
            left,
            operand.type,
            { start, end: leftEnd },
            at,
            operand,
          );
          leftEnd = operand.end;
          return { operator, left, operand };
        });
        return { kind: "chain", start, end, type, first, rest };
      }
      case "let": {
        const pairs = node.pairs.map(({ name, value }) => {
          // A stored one may be older than the function.
          if (!this.stored && findFunction(name.text)) {
            this.error(
              name,
              "invalid_argument",
              `„${name.text}“ heißt schon eine Funktion. Nimm einen anderen Namen`,
            );
          }
          const expression = this.expression(value, scope);
          const binding = { type: expression.type };
          scope = scopeOf([name.text], binding, scope);
          this.references.push({
            kind: "variable",
            start: name.start,
            end: name.end,
          });
          return { binding, value: expression };
        });
        const body = this.expression(node.body, scope);
        return { kind: "let", start, end, type: body.type, pairs, body };
      }
      case "call":
        return this.call(node, scope);
    }
  }

  private name(at: Range, name: string, scope: Scope): Expression {
    const { start, end } = at;
    const binding = findVariable(name, scope);
    if (binding) {
      this.references.push({ kind: "variable", start, end });
      return { kind: "variable", start, end, type: binding.type, binding };
    }
    const found = this.stored
      ? "missing"
      : this.schema.find(this.tableId, name);
    if (found !== "missing") {
      return this.fields(null, this.tableId, { start, end, parts: [{ name }] });
    }
    const truth = TRUTH.get(fold(name));
    if (truth !== undefined) {
      this.references.push({ kind: "boolean", start, end, value: truth });
      return constant(at, BOOLEAN, truth);
    }
    const definition = findFunction(name);
    if (definition) {
      this.error(
        at,
        "syntax",
        `Nach ${definition.name} fehlt eine Klammer, zum Beispiel ${definition.syntax}`,
      );
      return constant(at, UNKNOWN, null);
    }
    if (this.isFull()) return constant(at, UNKNOWN, null);
    const variables: string[] = [];
    for (let next = scope; next; next = next.parent) {
      variables.push(...next.names);
    }
    const variable = mostSimilar(name, variables);
    const field = variable ? null : this.similarField(this.tableId, name);
    this.error(
      at,
      "unknown_name",
      `„${shorten(name)}“ ist weder Feld noch Variable. Text steht in Anführungszeichen`,
      variable
        ? { text: `Meintest du „${variable}“?`, replacement: variable }
        : (field ?? {
            text: "Setz den Text in Anführungszeichen",
            replacement: quoteText(name),
          }),
    );
    return constant(at, UNKNOWN, null);
  }

  /** The fields that the parts of one name lead to, behind the base or from the entry itself. */
  private fields(
    base: Expression | null,
    tableId: string,
    { start, end, parts }: Step,
  ): Expression {
    const at = { start: base?.start ?? start, end };
    const found = this.schema.resolve(tableId, parts);
    if (!Array.isArray(found)) {
      this.unresolved(found, { start, end, parts }, base);
      return { ...at, ...hidden(base) };
    }
    return this.read(base, found, { start, end });
  }

  private step(base: Expression, step: Step): Expression {
    const type = itemType(base.type);
    if (type.kind === "entry" && type.tableId !== null) {
      return this.fields(base, type.tableId, step);
    }
    if (
      type.kind === "unknown" ||
      (type.kind === "entry" && type.to === "entry")
    ) {
      const ids = step.parts.flatMap((part) => ("id" in part ? [part.id] : []));
      if (ids.length === step.parts.length) {
        return this.read(base, ids.map(hiddenField), step);
      }
      // What is wrong before needs no second error.
      if (type.kind === "entry" || this.errors.length === 0) {
        this.error(step, "unknown_field", NO_ACCESS);
      }
    } else {
      this.error(
        step,
        "unknown_field",
        type.kind === "entry"
          ? "Von Aufgaben, Projekten und Seiten gibt es in Formeln nur den Namen"
          : "Nur hinter einer Verknüpfung steht mit Punkt ein weiteres Feld",
      );
    }
    return { start: base.start, end: step.end, ...hidden(base) };
  }

  private read(
    base: Expression | null,
    fields: FormulaField[],
    { start, end }: Range,
  ): Expression {
    this.references.push({
      kind: "field",
      start,
      end,
      fields,
      paths: base ? pathsOf(base.type) : [[]],
    });
    return fields.reduce<Expression | null>((from, field) => {
      if (field.state === "deleted") {
        this.error(
          { start, end },
          "deleted_field",
          field.name ? `Das Feld „${field.name}“ wurde gelöscht` : DELETED,
        );
        return { start, end, ...hidden(from) };
      }
      if (field.type === "button") {
        this.error(
          { start, end },
          "invalid_argument",
          `„${shorten(field.name)}“ ist ein Knopf und hat keinen Wert`,
        );
        return { start, end, ...hidden(from) };
      }
      if (field.type === "file") {
        this.error(
          { start, end },
          "invalid_argument",
          `„${shorten(field.name)}“ enthält Dateien. Formeln können Dateien nicht lesen`,
        );
        return { start, end, ...hidden(from) };
      }
      const paths = from ? pathsOf(from.type) : [[]];
      if (field.tableId !== "") {
        for (const via of paths) {
          this.uses.set([...via, field.id].join(), {
            tableId: field.tableId,
            fieldId: field.id,
            via,
          });
        }
      }
      if (from || field.type === "link" || field.type === "lookup") {
        this.crossesEntries = true;
      }
      let type = typeOfField(field, this.schema);
      const item = itemType(type);
      if (item.kind === "entry") {
        const next = paths.map((path) => [...path, field.id]);
        if (
          next.length > MAX_PATHS ||
          next.some((path) => path.length > MAX_PATH_STEPS)
        ) {
          this.error(
            { start, end },
            "too_complex",
            "Diese Formel geht über zu viele Verknüpfungen",
          );
          return { start, end, ...hidden(from) };
        }
        const entry = { ...item, paths: next };
        type = type.kind === "list" ? { kind: "list", of: entry } : entry;
      }
      return {
        kind: "field",
        start: from?.start ?? start,
        end,
        type: from?.type.kind === "list" ? listOf(type) : type,
        base: from,
        field: field.state === "hidden" ? null : field,
        fieldType: type,
      };
    }, base)!;
  }

  private unresolved(
    unresolved: Unresolved,
    step: Step,
    base: Expression | null,
  ) {
    const { problem, at, tableId, name } = unresolved;
    const through = unresolved.through ?? fieldOf(base);
    const behind = through?.name
      ? `„${through.name}“`
      : base && "Der verknüpfte Eintrag";
    if (problem === "hidden") {
      return this.error(step, "unknown_field", NO_ACCESS);
    }
    if (problem === "no_link") {
      return this.error(
        step,
        "unknown_field",
        `${behind ?? "Dieses Feld"} ist keine Verknüpfung zu Einträgen, dahinter gibt es kein weiteres Feld`,
      );
    }
    this.references.push({
      kind: "field",
      start: step.start,
      end: step.end,
      fields: [],
      paths: [],
      problem,
    });
    if (problem === "ambiguous") {
      return this.error(
        step,
        "ambiguous_field",
        `Mehrere Felder heißen „${shorten(name)}“. Wähl das richtige aus der Liste der Felder`,
      );
    }
    if (name === "") {
      const isId = step.parts.some((part) => "id" in part);
      return isId
        ? this.error(step, "deleted_field", DELETED)
        : this.error(step, "syntax", "Hier fehlt der Name eines Felds");
    }
    const before = step.parts.slice(0, at);
    this.error(
      step,
      "unknown_field",
      behind
        ? `${behind} hat kein Feld „${shorten(name)}“`
        : `Ein Feld „${shorten(name)}“ gibt es in dieser Tabelle nicht`,
      this.similarField(tableId, name, before),
    );
  }

  private similarField(
    tableId: string,
    name: string,
    before: NamePart[] = [],
  ): FormulaSuggestion | undefined {
    if (this.isFull()) return undefined;
    const similar = mostSimilar(name, this.schema.names(tableId));
    if (similar === null) return undefined;
    const path = [...before, { name: similar }].map((part) =>
      "id" in part ? `#${part.id}` : escapeName(part.name, true),
    );
    return {
      text: `Meintest du „${similar}“?`,
      ...(typeof this.schema.find(tableId, similar) !== "string" && {
        replacement: `{${path.join(".")}}`,
      }),
    };
  }

  private operation(
    operator: Operator,
    left: Type,
    right: Type,
    leftAt: Range,
    at: Range,
    rightAt: Range,
  ): Type {
    if (operator === "&") {
      this.noteWritten(left);
      this.noteWritten(right);
      return TEXT;
    }
    if (operator === "*" || operator === "/") {
      const verb = operator === "*" ? "multiplizieren" : "teilen";
      const types = [
        this.arithmetic(verb, left, leftAt),
        this.arithmetic(verb, right, rightAt),
      ] as const;
      if (types.some(({ kind }) => kind === "unknown")) return UNKNOWN;
      const [a, b] = types.map(formatOf) as [Format, Format];
      const format =
        operator === "*" ? mergeFormats([a, b]) : divideFormats(a, b);
      return { kind: "number", format };
    }
    if (operator === "+" || operator === "-") {
      return this.sum(operator, left, right, leftAt, at, rightAt);
    }
    this.comparison(left, right, at, operator !== "=" && operator !== "!=");
    return BOOLEAN;
  }

  private sum(
    operator: "+" | "-",
    left: Type,
    right: Type,
    leftAt: Range,
    at: Range,
    rightAt: Range,
  ): Type {
    const verb = operator === "+" ? "addieren" : "abziehen";
    if (operator === "+") {
      for (const { kind } of [left, right]) {
        if (kind !== "text" && kind !== "entry") continue;
        this.error(
          at,
          "type_mismatch",
          "Text lässt sich nicht addieren. Zum Verbinden nimm &",
          { text: "Nimm & statt +", replacement: "&" },
        );
        return UNKNOWN;
      }
    }
    const isDate = [left, right].map(({ kind }) => kind === "date");
    if (isDate[0] && isDate[1]) {
      if (operator === "+") {
        this.error(
          at,
          "type_mismatch",
          "Zwei Daten lassen sich nicht addieren, nur eine Zahl von Tagen",
        );
        return UNKNOWN;
      }
      this.noteZone(isMoment(left) !== isMoment(right));
      return NUMBER;
    }
    if (isDate[1] && operator === "-") {
      if (left.kind === "unknown" || left.kind === "blank") return left;
      this.error(
        rightAt,
        "type_mismatch",
        "Ein Datum lässt sich nur von einem Datum abziehen",
      );
      return UNKNOWN;
    }
    const types = [
      isDate[0] ? NUMBER : this.arithmetic(verb, left, leftAt),
      isDate[1] ? NUMBER : this.arithmetic(verb, right, rightAt),
    ];
    if (types.some(({ kind }) => kind === "unknown")) return UNKNOWN;
    if (isDate[0] || isDate[1]) {
      const type = isDate[0] ? left : right;
      this.noteZone(isMoment(type));
      return type;
    }
    const formats = [left, right].flatMap((type) =>
      type.kind === "number" ? [type.format] : [],
    );
    return { kind: "number", format: mergeFormats(formats) };
  }

  /** The type of a number to calculate with, unknown with an error for everything else. */
  private arithmetic(verb: string, type: Type, at: Range): Type {
    if (type.kind === "number" || type.kind === "unknown") return type;
    if (type.kind === "blank") return NUMBER;
    const isNumbers = type.kind === "list" && type.of.kind === "number";
    this.error(
      at,
      "type_mismatch",
      `${describeTypeFirst(type)} lässt sich nicht ${verb}${isNumbers ? ". Nimm zuerst zum Beispiel SUM" : ""}`,
      isNumbers ? this.sumOf(at) : undefined,
    );
    return UNKNOWN;
  }

  private sumOf = (at: Range): FormulaSuggestion => ({
    text: "Zähl die Liste mit SUM zusammen",
    replacement: `SUM(${this.textAt(at)})`,
  });

  private textAt = ({ start, end }: Range) =>
    this.source.slice(start, end).trim();

  private comparison(left: Type, right: Type, at: Range, ordered: boolean) {
    const kinds = [left, right].map(({ kind }) =>
      kind === "entry" ? "text" : kind,
    );
    this.noteZone(
      left.kind === "date" && right.kind === "date" && left.time !== right.time,
    );
    if (kinds.includes("unknown")) return;
    if (ordered && kinds.includes("boolean")) {
      return this.error(
        at,
        "type_mismatch",
        "Ja/Nein ist weder größer noch kleiner als etwas anderes",
      );
    }
    if (kinds.includes("blank") && !(ordered && kinds.includes("list"))) return;
    if (kinds.includes("list")) {
      return this.error(
        at,
        "type_mismatch",
        "Eine Liste lässt sich nicht direkt vergleichen. Mach zuerst mit JOIN einen Text daraus oder nimm FILTER",
      );
    }
    if (kinds[0] !== kinds[1]) {
      this.error(
        at,
        "type_mismatch",
        `${describeTypeFirst(left)} und ${describeType(right)} lassen sich nicht vergleichen`,
      );
    }
  }

  private noteZone(isUsed: boolean) {
    if (isUsed) this.usesTimeZone = true;
  }

  /** A value of this type becomes text. */
  private noteWritten(type: Type) {
    this.noteZone(isMoment(type));
    if (itemType(type).kind === "number") this.writesNumbers = true;
  }

  private call(node: Node & { kind: "call" }, scope: Scope): Expression {
    const { start, end, name } = node;
    const definition = findFunction(name.text);
    if (!definition) {
      const similar = similarFunction(name.text);
      this.error(
        name,
        "unknown_function",
        `Die Funktion ${shorten(name.text.toUpperCase())} gibt es nicht`,
        similar
          ? { text: `Meintest du ${similar}?`, replacement: similar }
          : undefined,
      );
    }
    const args: Expression[] = [];
    let items: Items | null = null;
    for (const arg of node.args) {
      const sees =
        !definition || paramAt(definition, args.length)?.mode === "each";
      if (sees) {
        items ??= {
          current: {
            type: definition && args[0] ? itemType(args[0].type) : UNKNOWN,
          },
          index: { type: NUMBER },
        };
      }
      args.push(this.expression(arg, sees ? withItems(scope, items!) : scope));
    }
    if (!definition || !this.hasFittingCount(definition, node)) {
      return constant(node, UNKNOWN, null);
    }
    for (const [index, arg] of args.entries()) {
      this.argument(paramAt(definition, index)!, arg);
    }
    const call = this.asCall(node, args);
    const { result, usesNow, usesTimeZone } = definition;
    const type = typeof result === "function" ? result(call) : result;
    if (usesNow) this.usesNow = true;
    this.noteZone(
      typeof usesTimeZone === "function"
        ? usesTimeZone(call)
        : usesTimeZone === true,
    );
    return { kind: "call", start, end, type, definition, args, items };
  }

  private hasFittingCount(
    { name, params, syntax }: FunctionDefinition,
    { start, end, args }: Node & { kind: "call" },
  ): boolean {
    const least = params.reduce(
      (count, { many, optional }) => count + (many ?? (optional ? 0 : 1)),
      0,
    );
    const isOpen = params.at(-1)?.many !== undefined;
    if (args.length >= least && (isOpen || args.length <= params.length)) {
      return true;
    }
    if (args.length > params.length) {
      for (const [index, before] of args.entries()) {
        const after = args[index + 1];
        if (
          before.kind === "number" &&
          after?.kind === "number" &&
          before.end + 1 === after.start
        ) {
          this.add(
            decimalComma(
              before,
              after,
              this.textAt({ start: before.start, end: after.end }).replace(
                ",",
                ".",
              ),
            ),
          );
          return false;
        }
      }
    }
    const count = isOpen
      ? `mindestens ${least}`
      : least === params.length
        ? least === 0
          ? "keine"
          : `${least}`
        : `${least} bis ${params.length}`;
    this.error(
      { start, end },
      "argument_count",
      `${name} braucht ${count} ${count === "1" || count === "mindestens 1" ? "Angabe" : "Angaben"}: ${syntax}`,
    );
    return false;
  }

  private argument(param: Param<unknown>, arg: Expression) {
    if (!param.accepts(arg.type)) {
      const isSum =
        param.needs === "eine Zahl" &&
        arg.type.kind === "list" &&
        arg.type.of.kind === "number";
      return this.error(
        arg,
        "type_mismatch",
        `Hier wird ${param.needs} gebraucht, das ist ${describeType(arg.type)}`,
        isSum ? this.sumOf(arg) : undefined,
      );
    }
    if (param.writes) this.noteWritten(arg.type);
    if (arg.kind !== "constant" || arg.type.kind === "unknown") return;
    try {
      const problem = param.problem?.(arg.value, this.run);
      if (problem) this.error(arg, "invalid_argument", problem);
    } catch (reason) {
      if (!(reason instanceof Limit)) throw reason;
      this.error(arg, "too_complex", "Diese Formel hat zu aufwendige Muster");
    }
  }

  private asCall(node: Node & { kind: "call" }, args: Expression[]): Call {
    const typeAt = (index: number) => args[index]?.type ?? BLANK;
    return {
      types: args.map(({ type }) => type),
      constant: (index) => {
        const arg = args[index];
        return arg?.kind === "constant" ? arg.value : undefined;
      },
      compare: (left, right) =>
        this.comparison(typeAt(left), typeAt(right), args[right]!, false),
      merge: (indexes, items = false) => {
        const merged = new Set<Type>();
        let first: number | null = null;
        let type: Type = BLANK;
        for (const index of indexes) {
          const next = items ? itemType(typeAt(index)) : typeAt(index);
          if (next.kind === "blank" || merged.has(next)) continue;
          merged.add(next);
          first ??= index;
          const both = unify([type, next]);
          if (both === null) {
            this.mismatch(node, args, first, index);
            return UNKNOWN;
          }
          type = both;
        }
        this.noteZone(isMoment(type) && ![...merged].every(isMoment));
        return type;
      },
    };
  }

  /** Two arguments of which either can become the result, but not with the same type. */
  private mismatch(
    node: Node & { kind: "call" },
    args: Expression[],
    first: number,
    second: number,
  ) {
    const isText = (index: number) =>
      ["text", "entry"].includes(args[index]!.type.kind);
    const isScalar = (index: number) => args[index]!.type.kind !== "list";
    // Everything but a list can become text.
    const other = isText(second) ? first : second;
    const fixable = (isText(first) || isText(second)) && isScalar(other);
    const at = fixable ? other : second;
    const against = args[at === first ? second : first]!;
    const text = this.textAt(args[at]!);
    const isPlain = node.args[at]!.kind !== "chain" || text.startsWith("(");
    this.error(
      args[at]!,
      "type_mismatch",
      `Das ist ${describeType(args[at]!.type)}, an anderer Stelle steht hier ${describeType(against.type)}. Beides muss vom selben Typ sein`,
      fixable
        ? {
            text: 'Mach mit & "" einen Text daraus',
            replacement: `${isPlain ? text : `(${text})`} & ""`,
          }
        : undefined,
    );
  }
}

const shorten = (name: string) => {
  const signs = [...name];
  return signs.length > 100 ? `${signs.slice(0, 100).join("")}…` : name;
};

const DELETED = "Ein Feld dieser Formel wurde gelöscht";
const NO_ACCESS =
  "Auf die Felder hinter dieser Verknüpfung hast du keinen Zugriff";

const constant = (
  { start, end }: Range,
  type: Type,
  value: Value,
): Expression => ({ kind: "constant", start, end, type, value });

const hidden = (base: Expression | null) =>
  ({
    kind: "field",
    type: UNKNOWN,
    base,
    field: null,
    fieldType: UNKNOWN,
  }) as const;

const fieldOf = (base: Expression | null) =>
  base?.kind === "field" ? base.field : null;

const paramAt = ({ params }: FunctionDefinition, index: number) =>
  params[index] ??
  (params.at(-1)?.many === undefined ? undefined : params.at(-1));

const formatOf = (type: Type): Format =>
  type.kind === "number" ? type.format : { kind: "plain" };

const pathsOf = (type: Type) => {
  const item = itemType(type);
  return item.kind === "entry" ? item.paths : [];
};

const scopeOf = (names: string[], binding: Binding, parent: Scope): Scope => ({
  names,
  folded: names.map(fold),
  binding,
  parent,
});

const withItems = (parent: Scope, { current, index }: Items): Scope =>
  scopeOf(["index"], index, scopeOf(["current", "aktuell"], current, parent));

/** The innermost one, but an exact match goes before one that differs in case. */
function findVariable(name: string, scope: Scope): Binding | null {
  const folded = fold(name);
  let similar: Binding | null = null;
  for (let next = scope; next; next = next.parent) {
    if (!next.folded.includes(folded)) continue;
    if (next.names.includes(name)) return next.binding;
    similar ??= next.binding;
  }
  return similar;
}
