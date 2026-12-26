import {
  MAX_BASE_ENTRIES,
  MAX_ENTRY_BYTES,
  MAX_STRUCTURE_BYTES,
} from "./rules";

/**
 * Finds the entries in the bytes of a file, so that each is parsed on its own. A file that is parsed
 * as a whole takes many times its size in memory when it is made for that: every {} of three bytes
 * becomes an object. Only the places are found here, whether it is JSON tells JSON.parse, for each
 * entry and for the rest. Without database access.
 */

export class BaseFileError extends Error {
  constructor(
    readonly code: "invalid_json" | "invalid_format" | "too_large",
    message: string,
    /** Where, by names of the format and numbers from 0. */
    readonly path: (string | number)[] = [],
  ) {
    super(message);
  }
}

export type CutFile = {
  /** The JSON with every list of entries empty. */
  rest: Buffer;
  /** In their order. table counts the tables from 0. */
  entries: { table: number; start: number; end: number }[];
  /**
   * Lists that no import takes over and that can be long, by their name: rest has them empty as well, whatever
   * they hold.
   */
  leftOut: string[];
};

const QUOTE = 0x22;
const BACKSLASH = 0x5c;
const COMMA = 0x2c;
const COLON = 0x3a;
const [OPEN, CLOSE] = [0x7b, 0x7d];
const [OPEN_LIST, CLOSE_LIST] = [0x5b, 0x5d];
const isSpace = (byte: number) =>
  byte === 0x20 || byte === 0x0a || byte === 0x0d || byte === 0x09;

const broken = (path: (string | number)[] = []) =>
  new BaseFileError("invalid_json", "Not valid JSON.", path);

/** The place behind the string that starts at the quote. */
function skipString(bytes: Buffer, start: number): number {
  for (let end = start; ;) {
    end = bytes.indexOf(QUOTE, end + 1);
    if (end < 0) throw broken();
    let escapes = 0;
    while (bytes[end - 1 - escapes] === BACKSLASH) escapes++;
    if (escapes % 2 === 0) return end + 1;
  }
}

/** The place behind the object or list that starts at the bracket. */
function skipObject(bytes: Buffer, start: number): number {
  let depth = 0;
  for (let at = start; at < bytes.length;) {
    const byte = bytes[at]!;
    if (byte === QUOTE) {
      at = skipString(bytes, at);
      continue;
    }
    if (byte === OPEN || byte === OPEN_LIST) depth++;
    else if (byte === CLOSE || byte === CLOSE_LIST) depth--;
    at++;
    if (depth === 0) return at;
  }
  throw broken();
}

export function cutEntries(bytes: Buffer): CutFile {
  const entries: CutFile["entries"] = [];
  const kept: Buffer[] = [];
  let keptFrom = 0;
  // Of the open objects and lists. Only the keys on the way to the entries matter: tables in the
  // file, entries in a table.
  const open: number[] = [];
  let key = "";
  let inTables = false;
  let table = -1;
  const seen = { tables: false, entries: false };
  const leftOut = new Set<string>();

  /** Reads the list of entries behind its bracket and returns the place of the closing one. */
  const cutList = (start: number): number => {
    let at = start;
    for (let count = 0; ; count++) {
      while (isSpace(bytes[at]!)) at++;
      if (count === 0 && bytes[at] === CLOSE_LIST) return at;
      const path = ["tables", table, "entries", count];
      if (bytes[at] !== OPEN) {
        throw new BaseFileError("invalid_format", "Expected an object.", path);
      }
      if (entries.length === MAX_BASE_ENTRIES) {
        throw new BaseFileError(
          "too_large",
          `At most ${MAX_BASE_ENTRIES} entries. Split the file into several imports.`,
        );
      }
      const end = skipObject(bytes, at);
      if (end - at > MAX_ENTRY_BYTES) {
        throw new BaseFileError(
          "too_large",
          `An entry takes at most ${MAX_ENTRY_BYTES} bytes.`,
          path,
        );
      }
      entries.push({ table, start: at, end });
      at = end;
      while (isSpace(bytes[at]!)) at++;
      if (bytes[at] === CLOSE_LIST) return at;
      if (bytes[at] !== COMMA) throw broken(path);
      at++;
    }
  };

  for (let at = 0; at < bytes.length;) {
    const byte = bytes[at]!;
    if (byte === QUOTE) {
      const end = skipString(bytes, at);
      let next = end;
      while (isSpace(bytes[next]!)) next++;
      if (bytes[next] === COLON) {
        const level = open.length;
        const name = bytes.toString(
          "latin1",
          at + 1,
          Math.min(end - 1, at + 10),
        );
        key = "";
        if (level === 1 && name === "tables") key = name;
        else if (level === 1 && name === "apps") key = name;
        else if (
          level === 3 &&
          inTables &&
          (name === "entries" || name === "comments")
        ) {
          key = name;
        }
        if (key === "tables" || key === "entries") {
          // JSON.parse would only take the last one.
          if (seen[key]) throw broken();
          seen[key] = true;
        }
      }
      at = end;
      continue;
    }
    if (byte === OPEN || byte === OPEN_LIST) {
      open.push(byte);
      // The format is flat, and a list of brackets would only fill the memory.
      if (open.length > 20) throw broken();
      if (open.length === 2) inTables = key === "tables" && byte === OPEN_LIST;
      if (open.length === 3 && inTables) {
        table++;
        seen.entries = false;
      }
      if ((key === "apps" || key === "comments") && byte === OPEN_LIST) {
        const end = skipObject(bytes, at) - 1;
        if (bytes.subarray(at + 1, end).some((one) => !isSpace(one))) {
          leftOut.add(key === "apps" ? key : `tables.${key}`);
        }
        kept.push(bytes.subarray(keptFrom, at + 1));
        at = keptFrom = end;
        key = "";
        continue;
      }
      if (open.length === 4 && key === "entries" && byte === OPEN_LIST) {
        kept.push(bytes.subarray(keptFrom, at + 1));
        at = keptFrom = cutList(at + 1);
        key = "";
        continue;
      }
      key = "";
    } else if (byte === CLOSE || byte === CLOSE_LIST) {
      open.pop();
      if (open.length === 1) inTables = false;
    } else if (byte === COMMA) key = "";
    at++;
  }
  kept.push(bytes.subarray(keptFrom));
  const rest = Buffer.concat(kept);
  if (rest.length > MAX_STRUCTURE_BYTES) {
    throw new BaseFileError(
      "too_large",
      `Everything but the entries, comments and apps takes at most ${MAX_STRUCTURE_BYTES} bytes.`,
    );
  }
  return { rest, entries, leftOut: [...leftOut] };
}

/** The JSON of a part of the file. */
export function parsePart(
  bytes: Uint8Array,
  path: (string | number)[] = [],
): unknown {
  try {
    return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  } catch {
    throw broken(path);
  }
}
