export const TOKEN_NAME_MAX_LENGTH = 60;

/** The trimmed name, or null when it is empty, too long or holds control characters. */
export function normalizeTokenName(input: string): string | null {
  const name = input.trim();
  if (!name || name.length > TOKEN_NAME_MAX_LENGTH) return null;
  if (/[\u0000-\u001f\u007f]/.test(name)) return null;
  return name;
}
