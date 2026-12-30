import type { TokenLimits } from "@/lib/rate-limit/values";
import {
  isAbove,
  isChatAbove,
  TOKEN_AREAS,
  TOKEN_RIGHTS,
  type ChatLevel,
  type TokenAccess,
  type TokenArea,
  type TokenLevel,
  type TokenRight,
} from "./levels";
import type { ScopeOption, StoredScope } from "./scope";

/** All that restricts a token. */
export type TokenRights = StoredScope &
  TokenAccess & {
    excludesPersonal: boolean;
    limits: TokenLimits;
  };

/** Something that a changed token may do and could not before. */
export type TokenGain =
  /**
   * To change things for a token from before the levels that only read, and personal areas where the token names or covers
   * them.
   */
  | { kind: "write" | "personal" }
  | { kind: "level"; area: TokenArea; from: TokenLevel; to: TokenLevel }
  | { kind: "chat"; from: ChatLevel; to: ChatLevel }
  | { kind: "right"; right: TokenRight }
  /** Every workspace, with the personal areas or without. */
  | { kind: "all"; personal: boolean }
  /** As a whole, with the personal areas in it or without. */
  | { kind: "workspace"; id: string; name: string; personal: boolean }
  | {
      kind: "place";
      place: "project" | "teamspace" | "base" | "personal";
      id: string;
      name: string;
      /** Whether a project or base lies in a personal area. */
      personal: boolean;
      workspaceName: string;
    }
  /** to: null for that of the instance alone. */
  | {
      kind: "limit";
      limit: keyof TokenLimits;
      from: number;
      to: number | null;
    };

/** What a confirmation names, the same for the same gain. */
export function gainKey(gain: TokenGain): string {
  switch (gain.kind) {
    case "all":
      return gain.personal ? "all" : "all:team";
    case "workspace":
      return `workspace:${gain.id}${gain.personal ? "" : ":team"}`;
    case "place":
      return `place:${gain.id}`;
    case "level":
      return `level:${gain.area}:${gain.to}`;
    case "chat":
      return `chat:${gain.to}`;
    case "right":
      return `right:${gain.right}`;
    case "limit":
      return `limit:${gain.limit}:${gain.to ?? "none"}`;
    default:
      return gain.kind;
  }
}

/** options: what the account reaches. Whatever is new in the restriction is one of them, see resolveScope. */
export function gainsOf(
  options: ScopeOption[],
  before: TokenRights,
  after: TokenRights,
): TokenGain[] {
  const gains: TokenGain[] = [];
  const personal = !after.excludesPersonal;
  // Otherwise the levels tell it.
  const readEverything = before.readOnly && before.levels.projects === "manage";
  if (readEverything && !after.readOnly) gains.push({ kind: "write" });
  for (const area of TOKEN_AREAS) {
    const from = before.levels[area];
    const to = after.levels[area];
    if (isAbove(to, from)) gains.push({ kind: "level", area, from, to });
  }
  if (isChatAbove(after.chat, before.chat)) {
    gains.push({ kind: "chat", from: before.chat, to: after.chat });
  }
  for (const right of TOKEN_RIGHTS) {
    if (after.rights[right] && !before.rights[right]) {
      gains.push({ kind: "right", right });
    }
  }
  if (before.workspaceIds !== null) {
    if (after.workspaceIds === null) gains.push({ kind: "all", personal });
    else {
      for (const option of options) {
        if (before.workspaceIds.includes(option.id)) continue;
        if (after.workspaceIds.includes(option.id)) {
          const { id, name } = option;
          gains.push({ kind: "workspace", id, name, personal });
          continue;
        }
        const add = (
          place: "project" | "teamspace" | "base" | "personal",
          offered: { id: string; name: string; personal?: boolean }[],
        ) => {
          for (const { id, name, personal: isPersonal = false } of offered) {
            if (before.placeIds.includes(id) || !after.placeIds.includes(id)) {
              continue;
            }
            gains.push({
              kind: "place",
              ...{ place, id, name },
              personal: isPersonal,
              workspaceName: option.name,
            });
          }
        };
        add("project", option.projects);
        add("teamspace", option.teamspaces);
        add("base", option.bases);
        add("personal", option.personal);
      }
    }
  }
  if (before.excludesPersonal && !after.excludesPersonal) {
    gains.push({ kind: "personal" });
  }
  for (const limit of ["requests", "changes", "concurrent"] as const) {
    const from = before.limits[limit];
    const to = after.limits[limit];
    if (from !== null && (to === null || to > from)) {
      gains.push({ kind: "limit", limit, from, to });
    }
  }
  return gains;
}
