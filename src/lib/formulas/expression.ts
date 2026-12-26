import type { Range } from "./errors";
import type { FunctionDefinition } from "./functions/define";
import type { Operator } from "./lexer";
import type { FormulaField } from "./schema";
import type { Type } from "./types";
import type { Value } from "./values";

/** A checked part of a formula, ready to be calculated. */
export type Expression = Range & { type: Type } & (
    | { kind: "constant"; value: Value }
    | { kind: "variable"; binding: Binding }
    /** Of the entry itself without a base. Null when it is hidden. */
    | {
        kind: "field";
        base: Expression | null;
        field: FormulaField | null;
        /** Without the lists that its base makes of it. */
        fieldType: Type;
      }
    | { kind: "chain"; first: Expression; rest: Operation[] }
    | { kind: "minus"; operand: Expression }
    | {
        kind: "call";
        definition: FunctionDefinition;
        args: Expression[];
        items: Items | null;
      }
    | {
        kind: "let";
        pairs: { binding: Binding; value: Expression }[];
        body: Expression;
      }
  );
export type Operation = {
  operator: Operator;
  /** Of everything to the left. */
  left: Type;
  operand: Expression;
};
/** A variable, told apart by its identity. */
export type Binding = { type: Type };
/** What an expression sees that is calculated for the items of a list. */
export type Items = { current: Binding; index: Binding };

/** A field that a formula reads. */
export type FieldUse = {
  tableId: string;
  fieldId: string;
  /** The link fields that lead to its entry, empty for the entry of the formula. */
  via: string[];
};
