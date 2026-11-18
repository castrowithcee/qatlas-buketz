export const PROJECT_NAME_MAX_LENGTH = 100;

/** Trimmed name with inner whitespace collapsed; null when empty or too long. */
export function normalizeProjectName(input: string): string | null {
  const name = input.trim().replace(/\s+/g, " ");
  if (name === "" || name.length > PROJECT_NAME_MAX_LENGTH) return null;
  return name;
}
