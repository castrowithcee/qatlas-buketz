import { Decimal } from "decimal.js";

import {
  addToDate,
  DAY_LENGTH,
  DateValue,
  isTimeZone,
  toMoment,
} from "./dates";
import { fail, Fault, Limit, type FormulaError, type Range } from "./errors";
import type { Binding, Expression, Items, Operation } from "./expression";
import type { Param } from "./functions/define";
import { ITEMS_PER_STEP, MAX_EVALUATION_DEPTH } from "./limits";
import type { FormulaField } from "./schema";
import { itemType, type Type } from "./types";
import { Run } from "./run";
import {
  decimal,
  EntryValue,
  fromInput,
  inRange,
  isBlank,
  kindOf,
  toOutput,
  UNAVAILABLE,
  ZERO,
  type FormulaInput,
  type FormulaOutput,
  type Scalar,
  type Value,
} from "./values";

export type FormulaContext = {
  /** The entry that the formula is calculated for. */
  entryId: string;
  /** The value of a field of an entry. Asked only for what the uses of the formula list. */
  read(entryId: string, fieldId: string): FormulaInput;
  now: Date;
  /** An IANA name. */
  timeZone: string;
};

export type FormulaResult =
  | { status: "value"; value: FormulaOutput }
  /** It depends on something that may not be seen. Neither empty nor an error. */
  | { status: "unavailable" }
  | { status: "error"; error: FormulaError };

export function calculate(
  root: Expression,
  { entryId, read, now, timeZone }: FormulaContext,
): FormulaResult {
  const failed = ({ code, message, start, end }: Fault): FormulaResult => ({
    status: "error",
    error: { code, start, end, message },
  });
  const whole = (fault: Fault) => {
    Object.assign(fault, { start: root.start, end: root.end });
    return failed(fault);
  };
  if (!isTimeZone(timeZone)) {
    return whole(
      new Fault("invalid_time_zone", "Diese Zeitzone gibt es nicht"),
    );
  }
  try {
    const run = new Run(now.getTime(), timeZone);
    const value = new Evaluation(run, entryId, read).value(root, null);
    if (Array.isArray(value)) run.spendTexts(value);
    return { status: "value", value: toOutput(value) };
  } catch (reason) {
    if (reason === UNAVAILABLE) return { status: "unavailable" };
    if (reason instanceof Fault) return failed(reason);
    // The caller may have used up most of the stack.
    if (
      reason instanceof RangeError ||
      (reason instanceof Error && reason.name === "InternalError")
    ) {
      return whole(tooDeep());
    }
    throw reason;
  }
}

const tooDeep = () => new Limit("In der Formel hängt zu viel voneinander ab");

/** The values of variables, from the inside out. */
type Frame = {
  binding: Binding;
  value: () => Value;
  outer: Frame;
} | null;

class Evaluation {
  private depth = 0;

  constructor(
    private readonly run: Run,
    private readonly entryId: string,
    private readonly read: FormulaContext["read"],
  ) {}

  value(expression: Expression, frame: Frame): Value {
    this.run.spend(1);
    if (++this.depth > MAX_EVALUATION_DEPTH) throw tooDeep();
    try {
      return this.calculate(expression, frame);
    } catch (reason) {
      throw place(reason, expression);
    } finally {
      this.depth--;
    }
  }

  private calculate(expression: Expression, frame: Frame): Value {
    switch (expression.kind) {
      case "constant":
        return expression.value;
      case "variable":
        return this.variable(expression.binding, frame);
      case "field":
        return this.field(expression, frame);
      case "minus": {
        const value = this.value(expression.operand, frame);
        return value === null ? ZERO : numberFrom(value).negated();
      }
      case "chain":
        return this.chain(expression, frame);
      case "let": {
        for (const { binding, value } of expression.pairs) {
          const outer = frame;
          frame = {
            binding,
            value: once(() => this.value(value, outer)),
            outer,
          };
        }
        return this.value(expression.body, frame);
      }
      case "call":
        return this.call(expression, frame);
    }
  }

  private variable(binding: Binding, frame: Frame): Value {
    let steps = 0;
    for (let next = frame; next; next = next.outer) {
      if (next.binding === binding) {
        this.run.spend(steps / 16);
        return next.value();
      }
      steps++;
    }
    throw new Error("A checked formula knows its variables.");
  }

  private field(
    { base, field, fieldType }: Expression & { kind: "field" },
    frame: Frame,
  ): Value {
    if (!field) throw UNAVAILABLE;
    if (!base) return this.input(this.entryId, field, fieldType);
    const from = this.value(base, frame);
    if (from instanceof EntryValue) {
      return this.input(from.id, field, fieldType);
    }
    if (!Array.isArray(from)) return null;
    const values: Scalar[] = [];
    for (const entry of from) {
      this.run.spend(1);
      const value = this.input((entry as EntryValue).id, field, fieldType);
      if (Array.isArray(value)) {
        this.run.reserveList(values.length + value.length);
        for (const item of value) values.push(item);
      } else if (value !== null && value !== "") {
        values.push(value);
      }
    }
    return values;
  }

  private input(entryId: string, field: FormulaField, type: Type): Value {
    const value = fromInput(this.read(entryId, field.id), type);
    if (Array.isArray(value)) this.run.spend(value.length / ITEMS_PER_STEP);
    return value;
  }

  private chain(
    { first, rest }: Expression & { kind: "chain" },
    frame: Frame,
  ): Value {
    if (rest[0]!.operator === "&") {
      const texts = [{ left: first.type, operand: first }, ...rest].map(
        ({ operand }) =>
          this.run.text(this.value(operand, frame), operand.type),
      );
      return this.run.join(texts, "");
    }
    let value = this.value(first, frame);
    for (const operation of rest) {
      const right = this.value(operation.operand, frame);
      try {
        value = this.operation(operation, value, right);
      } catch (reason) {
        throw place(reason, operation.operand);
      }
    }
    return value;
  }

  private operation(
    { operator, left: leftType, operand }: Operation,
    left: Value,
    right: Value,
  ): Value {
    const { run } = this;
    switch (operator) {
      case "=":
        return run.equal(left, right);
      case "!=":
        return !run.equal(left, right);
      case "<":
      case "<=":
      case ">":
      case ">=": {
        const isDate = leftType.kind === "date" || operand.type.kind === "date";
        const order =
          left === null && right === null && isDate
            ? null
            : run.compare(left, right);
        // A missing date is neither earlier nor later.
        if (order === null) return false;
        if (operator === "<") return order < 0;
        if (operator === "<=") return order <= 0;
        return operator === ">" ? order > 0 : order >= 0;
      }
      case "*":
        return inRange(numberFrom(left).times(numberFrom(right)));
      case "/": {
        const divisor = numberFrom(right);
        if (divisor.isZero()) {
          fail("division_by_zero", "Durch 0 lässt sich nicht teilen");
        }
        return inRange(numberFrom(left).div(divisor));
      }
      default:
        break;
    }
    const isDate = [
      (kindOf(left) ?? leftType.kind) === "date",
      (kindOf(right) ?? operand.type.kind) === "date",
    ];
    if (!isDate[0] && !isDate[1]) {
      const [a, b] = [numberFrom(left), numberFrom(right)];
      return inRange(operator === "+" ? a.plus(b) : a.minus(b));
    }
    if (isDate[0] && isDate[1]) {
      if (left === null || right === null) return null;
      const [a, b] = [left, right].map((date) =>
        (left as DateValue).time === (right as DateValue).time
          ? (date as DateValue)
          : toMoment(date as DateValue, run.timeZone),
      ) as [DateValue, DateValue];
      return decimal(a.at - b.at).div(DAY_LENGTH);
    }
    // Only a missing date can stand before the minus.
    if (isDate[1] && operator === "-") return null;
    const [date, days] = isDate[0] ? [left, right] : [right, left];
    if (date === null) return null;
    const amount = numberFrom(days).toNumber();
    return addToDate(
      date as DateValue,
      operator === "+" ? amount : -amount,
      "day",
      run.timeZone,
    );
  }

  private call(
    { definition, args, items, type }: Expression & { kind: "call" },
    frame: Frame,
  ): Value {
    let isMissing = false;
    const read = (param: Param<unknown>, arg: Expression): unknown => {
      const readFrom = (from: Frame) => {
        const value = this.value(arg, from);
        if (param.blank && value === null) {
          isMissing = true;
          return null;
        }
        try {
          return param.read(value, this.run, arg.type);
        } catch (reason) {
          throw place(reason, arg);
        }
      };
      if (param.mode === "lazy") return () => readFrom(frame);
      if (param.mode === "each") {
        return (item: Scalar, index: number) =>
          readFrom(withItems(frame, items!, item, index));
      }
      return readFrom(frame);
    };
    const values = definition.params.map((param, index) =>
      param.many === undefined
        ? args[index] && read(param, args[index])
        : args.slice(index).map((arg) => read(param, arg)),
    );
    if (isMissing) return null;
    try {
      return this.finish(definition.run(this.run, ...values), type);
    } catch (reason) {
      if (reason instanceof Fault && reason.argument !== null) {
        place(reason, args[reason.argument] ?? { start: -1, end: -1 });
      }
      throw reason;
    }
  }

  /** Holds a function to its type and to the limits. */
  private finish(value: Value, type: Type): Value {
    if (Array.isArray(value)) {
      this.run.reserveList(value.length);
      this.run.spend(value.length / ITEMS_PER_STEP);
      const of = itemType(type);
      return value.flatMap((item) => {
        const finished = this.conform(item, of);
        return isBlank(finished) ? [] : [finished as Scalar];
      });
    }
    if (typeof value === "string") this.run.reserveText(value.length);
    if (value instanceof Decimal) return inRange(value);
    return this.conform(value, type);
  }

  /** Of values that stand in for each other one can be an entry or a day. */
  private conform(value: Value, type: Type): Value {
    if (type.kind === "text" && value instanceof EntryValue) return value.name;
    if (
      type.kind === "date" &&
      type.time &&
      value instanceof DateValue &&
      !value.time
    ) {
      return toMoment(value, this.run.timeZone);
    }
    return value;
  }
}

function numberFrom(value: Value): Decimal {
  if (value === null) return ZERO;
  if (value instanceof Decimal) return value;
  return fail("type_mismatch", "Damit lässt sich nicht rechnen");
}

/** The first place a fault comes by is the one it is about. */
function place(reason: unknown, { start, end }: Range): unknown {
  if (reason instanceof Fault && reason.start < 0) {
    Object.assign(reason, { start, end });
  }
  return reason;
}

/** Calculated when it is needed first, and then never again. */
function once(calculate: () => Value): () => Value {
  let done: { value: Value } | { reason: unknown } | null = null;
  return () => {
    if (!done) {
      try {
        done = { value: calculate() };
      } catch (reason) {
        done = { reason };
      }
    }
    if ("reason" in done) throw done.reason;
    return done.value;
  };
}

function withItems(
  outer: Frame,
  { current, index }: Items,
  item: Scalar,
  position: number,
): Frame {
  return {
    binding: index,
    value: () => decimal(position),
    outer: { binding: current, value: () => item, outer },
  };
}
