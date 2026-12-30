import type { TokenLimits } from "@/lib/rate-limit/values";
import type { TokenGain } from "@/lib/tokens";
import {
  isReadOnlyFromBefore,
  TOKEN_AREAS,
  TOKEN_RIGHT_SWITCHES,
  TOKEN_RIGHTS,
  type ChatLevel,
  type TokenAccess,
  type TokenArea,
  type TokenLevel,
  type TokenLevels,
} from "@/lib/tokens/levels";

export const GONE = "nicht mehr erreichbar";

export const LIMIT_FIELDS = [
  ["requests", "Anfragen je Minute"],
  ["changes", "Geänderte Objekte je Minute"],
  ["concurrent", "Gleichzeitige Anfragen"],
] as const satisfies readonly (readonly [keyof TokenLimits, string])[];

export const AREAS: Record<TokenArea, string> = {
  projects: "Projekte",
  knowledge: "Wissen",
  bases: "Bases",
};
export const LEVELS: Record<TokenLevel, string> = {
  none: "kein Zugriff",
  read: "Lesen",
  comment: "Kommentieren",
  edit: "Bearbeiten",
  manage: "Verwalten",
};
export const CHAT_LEVEL_WORDS: Record<ChatLevel, string> = {
  none: LEVELS.none,
  read: LEVELS.read,
  write: "Schreiben",
};
export const READ_ONLY_FROM_BEFORE = "Nur lesen wie bisher";

export const levelsText = (levels: TokenLevels): string =>
  TOKEN_AREAS.map((area) => `${AREAS[area]}: ${LEVELS[levels[area]]}`).join(
    ", ",
  );

/** What a token may do, for the list. */
export function accessText(token: TokenAccess): string {
  // Deleting and importing do nothing for a token that changes nothing. In the chat it can delete what it wrote.
  const rights = TOKEN_RIGHTS.filter(
    (right) =>
      token.rights[right] &&
      (right === "export" ||
        !token.readOnly ||
        (right === "delete" && token.chat === "write")),
  ).map((right) => TOKEN_RIGHT_SWITCHES[right]);
  const levels = isReadOnlyFromBefore(token)
    ? READ_ONLY_FROM_BEFORE
    : levelsText(token.levels);
  const chat =
    token.chat === "none" ? "" : `, Chat: ${CHAT_LEVEL_WORDS[token.chat]}`;
  return `${levels}${chat} · Zusatzrechte: ${rights.join(", ") || "keine"}`;
}

function placeText(gain: Extract<TokenGain, { kind: "place" }>): string {
  const { place, name, personal, workspaceName } = gain;
  const words = {
    project: personal ? `Persönliches Projekt ${name}` : `Projekt ${name}`,
    teamspace: `Teamspace ${name}`,
    base: personal ? `Persönliche Base ${name}` : `Base ${name}`,
    personal: name,
  };
  return `${words[place]} (Workspace ${workspaceName})`;
}

/** What a changed token may do in addition. */
export function gainText(gain: TokenGain, thing = "das Token"): string {
  switch (gain.kind) {
    case "write":
      return "Schreiben, bisher nur lesen";
    case "level":
      return `${AREAS[gain.area]}: ${LEVELS[gain.to]}, bisher ${LEVELS[gain.from]}`;
    case "chat":
      return `Chat: ${CHAT_LEVEL_WORDS[gain.to]}, bisher ${CHAT_LEVEL_WORDS[gain.from]}`;
    case "right":
      return gain.right === "automate"
        ? `${TOKEN_RIGHT_SWITCHES.automate} einrichten, ändern und löschen. Sie laufen weiter, wenn das Token widerrufen wird oder abläuft.`
        : TOKEN_RIGHT_SWITCHES[gain.right];
    case "personal":
      return `Persönliche Bereiche, auch spätere, samt ihren Projekten und Bases, soweit ${thing} für sie gilt`;
    case "all":
      return `Alle Workspaces, auch künftige, ${gain.personal ? "samt persönlichen Bereichen" : "ohne persönliche Bereiche"}`;
    case "workspace":
      return `Der ganze Workspace ${gain.name}, auch spätere Orte darin, ${gain.personal ? "samt persönlichen Bereichen" : "ohne persönliche Bereiche"}`;
    case "place":
      return placeText(gain);
    case "limit": {
      const [, label] = LIMIT_FIELDS.find(([name]) => name === gain.limit)!;
      return `${label}: ${gain.to === null ? "nur noch die Grenze dieser Instanz" : `bis zu ${gain.to}`}, bisher höchstens ${gain.from}`;
    }
  }
}

/** Of the heading above the agents and their connections. */
export const AGENTS_ID = "agents";
