export type FormulaErrorCode =
  // While checking.
  | "empty"
  | "too_long"
  | "too_deep"
  | "too_complex"
  | "invalid_character"
  | "syntax"
  | "unknown_function"
  | "unknown_name"
  | "unknown_field"
  | "ambiguous_field"
  | "deleted_field"
  | "argument_count"
  | "invalid_argument"
  | "type_mismatch"
  // While fitting in with the other formulas.
  | "circular_field"
  | "chain_too_long"
  | "unstored_formula"
  | "unfit_format"
  // While calculating.
  | "division_by_zero"
  | "number_range"
  | "date_range"
  | "invalid_value"
  | "field_error"
  | "custom_error"
  | "invalid_time_zone"
  | "limit";

export type FormulaSuggestion = {
  /** A German sentence. */
  text: string;
  /** Takes the place of start to end of the error, when there is only one way to mend it. */
  replacement?: string;
};

export type FormulaError = {
  code: FormulaErrorCode;
  /** Where it is in the text that was checked, in UTF-16 units. */
  start: number;
  end: number;
  /** A German sentence. */
  message: string;
  suggestion?: FormulaSuggestion;
};

export type Range = { start: number; end: number };

/**
 * An error while calculating, which IFERROR can catch. Thrown without a stack, because a table can
 * have one per entry.
 */
export class Fault {
  start = -1;
  end = -1;
  constructor(
    readonly code: FormulaErrorCode,
    readonly message: string,
    /** The argument it is about, null for the whole call. */
    readonly argument: number | null = null,
  ) {}
}

/** A reached limit, which ends the evaluation. */
export class Limit extends Fault {
  constructor(message: string) {
    super("limit", message);
  }
}

export function fail(
  code: FormulaErrorCode,
  message: string,
  argument: number | null = null,
): never {
  throw new Fault(code, message, argument);
}
