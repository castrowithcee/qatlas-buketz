import { INSTRUCTIONS_MAX_LENGTH } from "@/lib/instructions/text";

export const TOO_LONG = `Die Anweisungen sind länger als ${INSTRUCTIONS_MAX_LENGTH} Zeichen. Kürze sie, deine Eingabe ist noch da.`;
export const INVALID_CHARACTERS =
  "Die Anweisungen enthalten unsichtbare Steuerzeichen. Entferne sie, deine Eingabe ist noch da.";
