import { hkdfSync } from "node:crypto";
import { readAuthSecret } from "@/lib/auth/config";

/** Keys that nothing else uses, and other ones for every purpose. */
export const secretFor = (
  part: "challenge" | "solution" | "turnstile",
  purpose: string,
) =>
  Buffer.from(
    hkdfSync(
      "sha256",
      readAuthSecret(),
      "",
      `bot-protection ${part} ${purpose}`,
      32,
    ),
  ).toString("hex");
