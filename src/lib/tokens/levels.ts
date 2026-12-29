/**
 * What a token may do, by area: projects with everything in them, knowledge (teamspaces and personal areas) and bases with
 * their apps. app.token_level knows which kind of place belongs to which area. A level never adds anything to what the
 * account may do: the ones below manage let through what the role of the catalog with the same name may do, manage lets
 * through all of it.
 */

/** From nothing to everything. */
export const TOKEN_LEVELS = [
  "none",
  "read",
  "comment",
  "edit",
  "manage",
] as const;
export type TokenLevel = (typeof TOKEN_LEVELS)[number];

export const TOKEN_AREAS = ["projects", "knowledge", "bases"] as const;
export type TokenArea = (typeof TOKEN_AREAS)[number];
export type TokenLevels = Record<TokenArea, TokenLevel>;

/**
 * What a token may do in the chat, which is no area of places: none in every token that does not name it, whatever else it
 * may do. app.acting_chat_level says what it reaches with that. Direct conversations are never among it.
 */
export const CHAT_LEVELS = ["none", "read", "write"] as const;
export type ChatLevel = (typeof CHAT_LEVELS)[number];

/** Apply to all areas, each only as far as its level and the account go. */
export const TOKEN_RIGHTS = ["delete", "export", "import", "automate"] as const;
export type TokenRight = (typeof TOKEN_RIGHTS)[number];
/**
 * Those that every token can have. Webhooks and rules run for a person, so the token of an agent of a workspace sets up
 * none, and a connection of an assistant does not reach them.
 */
export const COMMON_RIGHTS = TOKEN_RIGHTS.filter(
  (right) => right !== "automate",
);
export type TokenRightsHeld = Record<TokenRight, boolean>;
/** app.require_token_delete raises it, whichever way something goes to the trash. */
export const DELETE_RIGHT_STATE = "BZ003";
/** What the switch of each right is called in the interface. */
export const TOKEN_RIGHT_SWITCHES: Record<TokenRight, string> = {
  delete: "Löschen",
  export: "Exportieren",
  import: "Importieren",
  automate: "Webhooks und Regeln",
};

export type TokenAccess = {
  /**
   * Changes nothing outside the chat. With levels up to read that follows from them. With manage in every area it is a token from before the
   * levels, which reads whatever its account does, also what no reader sees.
   */
  readOnly: boolean;
  levels: TokenLevels;
  chat: ChatLevel;
  rights: TokenRightsHeld;
};

/** One of levels and readOnly has to be there. */
export type AccessInput = {
  levels?: TokenLevels;
  /**
   * Only with levels. By default as for a new token: deleting, but neither exporting nor importing. automate is off
   * unless it is named, because what it sets up outlives the token.
   */
  rights?: Omit<TokenRightsHeld, "automate"> & { automate?: boolean };
  /** For a token without levels, as from before them. */
  readOnly?: boolean;
  /** none without it. */
  chat?: ChatLevel;
};

/** Such a token reads more than the level read does, so it is a state of its own. */
export const isReadOnlyFromBefore = ({
  readOnly,
  levels,
}: Pick<TokenAccess, "readOnly" | "levels">): boolean =>
  readOnly && TOKEN_AREAS.every((area) => levels[area] === "manage");

export const isAbove = (level: TokenLevel, other: TokenLevel): boolean =>
  TOKEN_LEVELS.indexOf(level) > TOKEN_LEVELS.indexOf(other);

export const isChatAbove = (level: ChatLevel, other: ChatLevel): boolean =>
  CHAT_LEVELS.indexOf(level) > CHAT_LEVELS.indexOf(other);

/** As stored at the token, which refuses anything else. */
export function resolveAccess(
  input: AccessInput,
): TokenAccess | "invalid_levels" | "no_access" {
  const chat = input.chat ?? "none";
  if (!CHAT_LEVELS.includes(chat)) return "invalid_levels";
  if (!input.levels) {
    if (input.readOnly === undefined) return "invalid_levels";
    const writes = !input.readOnly;
    return {
      readOnly: input.readOnly,
      levels: { projects: "manage", knowledge: "manage", bases: "manage" },
      chat,
      rights: { delete: writes, export: true, import: writes, automate: false },
    };
  }
  const { projects, knowledge, bases } = input.levels;
  const all = [projects, knowledge, bases];
  if (
    input.readOnly !== undefined ||
    all.some((level) => !TOKEN_LEVELS.includes(level))
  ) {
    return "invalid_levels";
  }
  if (chat === "none" && all.every((level) => level === "none")) {
    return "no_access";
  }
  return {
    readOnly: !all.some((level) => isAbove(level, "read")),
    levels: { projects, knowledge, bases },
    chat,
    rights: {
      ...(input.rights ?? { delete: true, export: false, import: false }),
      automate: input.rights?.automate ?? false,
    },
  };
}
