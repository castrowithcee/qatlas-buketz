/** What synonyms may look like. Without database access, so client components can use it too. */

export const SYNONYM_MAX_TERMS = 20;
export const SYNONYM_TERM_MAX_LENGTH = 100;

/** Trimmed terms, each once whatever its case; null when they are not 2 to 20 words or sequences of words. */
export function normalizeSynonymTerms(input: string[]): string[] | null {
  const terms = new Map<string, string>();
  for (const raw of input) {
    const term = raw.trim().replace(/\s+/g, " ").normalize("NFC");
    if (
      term.length > SYNONYM_TERM_MAX_LENGTH ||
      !/[\p{L}\p{Nd}]/u.test(term) ||
      term.includes("\0") ||
      !term.isWellFormed()
    ) {
      return null;
    }
    if (!terms.has(term.toLowerCase())) terms.set(term.toLowerCase(), term);
  }
  return terms.size >= 2 && terms.size <= SYNONYM_MAX_TERMS
    ? [...terms.values()]
    : null;
}
