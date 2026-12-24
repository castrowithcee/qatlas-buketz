/** How large a board and what is written to it may be. */

/** Of the document that is stored. New fields and types of elements do not change it. */
export const BOARD_FORMAT = 1;

export const MAX_ELEMENTS = 10_000;
/** Of the encoded Yjs state. */
export const MAX_STATE_BYTES = 16_000_000;
/** One element as JSON in UTF-8, enough for a stroke of about 6,000 points. */
export const MAX_ELEMENT_BYTES = 256_000;
/** A whole board comes as a file instead. */
export const MAX_ELEMENTS_PER_WRITE = 500;

export const MAX_ID_LENGTH = 64;
/** Levels of arrays and objects inside one element. */
export const MAX_JSON_DEPTH = 32;
/** Far beyond any drawing. Above it, sums of coordinates lose their precision. */
export const MAX_COORDINATE = 10_000_000;

/** Of an imported file, with its images. */
export const MAX_FILE_BYTES = 64_000_000;
export const MAX_FILE_IMAGES = 500;
