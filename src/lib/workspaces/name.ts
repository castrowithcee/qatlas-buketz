export const WORKSPACE_NAME_MAX_LENGTH = 100;

/**
 * Trimmed name with inner whitespace collapsed; null when empty, too long or holding control
 * characters.
 */
export function normalizeWorkspaceName(input: string): string | null {
  const name = input.trim().replace(/\s+/g, " ");
  if (name === "" || name.length > WORKSPACE_NAME_MAX_LENGTH) return null;
  if (/\p{Cc}/u.test(name)) return null;
  return name;
}
