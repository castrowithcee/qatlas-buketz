import { normalizeTokenName } from "@/lib/tokens/name";

/** The rules of the name are those of a token, which shows it. */
export { TOKEN_NAME_MAX_LENGTH as AGENT_NAME_MAX_LENGTH } from "@/lib/tokens/name";
export const normalizeAgentName = normalizeTokenName;

export const AGENT_DESCRIPTION_MAX_LENGTH = 200;

/** One trimmed line, may be empty. Null when it is too long or holds control characters. */
export function normalizeAgentDescription(input: string): string | null {
  const description = input.trim();
  if (description.length > AGENT_DESCRIPTION_MAX_LENGTH) return null;
  return /[\u0000-\u001f\u007f]/.test(description) ? null : description;
}
