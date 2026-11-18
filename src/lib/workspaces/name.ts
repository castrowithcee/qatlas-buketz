export const WORKSPACE_NAME_MAX_LENGTH = 100;

/** Trimmed name with inner whitespace collapsed; null when empty or too long. */
export function normalizeWorkspaceName(input: string): string | null {
  const name = input.trim().replace(/\s+/g, " ");
  if (name === "" || name.length > WORKSPACE_NAME_MAX_LENGTH) return null;
  return name;
}
