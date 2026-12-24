import { LONG_TEXT_VALUE_MAX_LENGTH, MAX_LINKS } from "@/lib/fields/value";

/** What a formula may cost. Checked before the work is done, and out of reach of IFERROR. */

/** Characters of a formula as a person writes it. */
export const MAX_FORMULA_LENGTH = 10_000;
/** The stored form is longer, because it names every field by its id. */
export const MAX_STORED_LENGTH = 100_000;
/** Brackets and signs within each other. */
export const MAX_NESTING = 100;
/** Fields behind each other, as in {Supplier.Region}. */
export const MAX_PATH_STEPS = 10;
/** Different ways over links to the same entries, as IF can offer them. */
export const MAX_PATHS = 100;
export const MAX_ERRORS = 20;

/** Per evaluation, counted for every part, list item and stretch of text. */
export const MAX_STEPS = 100_000;
/** Parts and variables waiting for each other during an evaluation. */
export const MAX_EVALUATION_DEPTH = 600;
/** Characters that cost one step. */
export const TEXT_PER_STEP = 64;
/** Items of a list that cost one step when they are only passed on. */
export const ITEMS_PER_STEP = 10;
export const MAX_TEXT_LENGTH = LONG_TEXT_VALUE_MAX_LENGTH;
export const MAX_LIST_LENGTH = MAX_LINKS;

/** A further search in the same text costs this share of the text behind the match before. */
export const REPEATED_SEARCH_SHARE = 16;
/** Characters of a pattern that dates are written or read with. */
export const MAX_DATE_PATTERN_LENGTH = 200;

export const MAX_PATTERN_LENGTH = 1_000;
/** Instructions of a compiled pattern. */
export const MAX_PATTERN_SIZE = 10_000;
/** Instructions times characters that cost one step. */
export const PATTERN_WORK_PER_STEP = 100;

/** Formulas and lookups that read each other in a row. */
export const MAX_FORMULA_CHAIN = 50;
