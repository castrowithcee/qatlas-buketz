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
/** Parts of one name in braces, cut at its dots. */
export const MAX_NAME_PARTS = 200;
export const MAX_ERRORS = 20;

/** Per evaluation, counted for every part, list item and stretch of text. */
export const MAX_STEPS = 100_000;
/** Parts and variables waiting for each other during an evaluation. */
export const MAX_EVALUATION_DEPTH = 600;
/** Characters that cost one step. */
export const TEXT_PER_STEP = 32;
/** Items of a list that cost one step when they are only passed on. */
export const ITEMS_PER_STEP = 10;
export const MAX_TEXT_LENGTH = LONG_TEXT_VALUE_MAX_LENGTH;
export const MAX_LIST_LENGTH = MAX_LINKS;

/** Characters of a pattern that dates are written or read with. */
export const MAX_DATE_PATTERN_LENGTH = 200;

export const MAX_PATTERN_LENGTH = 1_000;
/** Instructions of a compiled pattern. */
export const MAX_PATTERN_SIZE = 10_000;
/** Reading one of the large classes of characters, as \p{L}, before it is used. */
export const CLASS_STEPS = 50;
/** Instructions times characters that cost one step. */
export const PATTERN_WORK_PER_STEP = 50;
/** Characters that cost one step when they are only searched for a fixed text of one character. */
export const SCANNED_PER_STEP = 10_000;

/** Of a logarithm, an exponential or a power that is not whole, which are sums of many parts. */
export const SERIES_STEPS = 200;
export const ROOT_STEPS = 20;

/** Between a moment and the clock of a zone. */
export const CLOCK_STEPS = 4;
/** Of the first use of another time zone, and how many a single evaluation can use. */
export const ZONE_STEPS = 20;
export const MAX_ZONES = 50;

/** Formulas and lookups that read each other in a row. */
export const MAX_FORMULA_CHAIN = 50;
