import library from "./library.json";

/**
 * The names and German search words of all symbols by group. For the server, and in the browser only
 * loaded with the selection. The shapes are in symbols.svg, see scripts/symbols.mjs.
 */
export const SYMBOL_LIBRARY = library as {
  group: string;
  symbols: [name: string, words: string][];
}[];

const NAMES = new Set(
  SYMBOL_LIBRARY.flatMap(({ symbols }) => symbols.map(([name]) => name)),
);

export const isSymbolName = (name: string) => NAMES.has(name);

/** A stored name, null for one that the library no longer has. */
export const knownSymbol = (name: string | null) =>
  name !== null && NAMES.has(name) ? name : null;
