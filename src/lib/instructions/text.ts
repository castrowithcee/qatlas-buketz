/** Every agent reads up to three of them whenever it starts: about 2000 tokens each. The database has the same limit. */
export const INSTRUCTIONS_MAX_LENGTH = 8000;

/** With \n as the only line break and nothing blank at the end, may be empty. */
export function checkInstructions(
  input: string,
):
  | { status: "ok"; text: string }
  | { status: "too_long" | "invalid_characters" } {
  const text = input.replace(/\r\n?/g, "\n").trimEnd();
  if (text.length > INSTRUCTIONS_MAX_LENGTH) return { status: "too_long" };
  // Everything but \t and \n.
  return /[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/.test(text)
    ? { status: "invalid_characters" }
    : { status: "ok", text };
}
