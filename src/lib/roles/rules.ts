/** What a role may be called: like a teamspace. Without database access, so client components can use it too. */
export {
  TEAMSPACE_NAME_MAX_LENGTH as ROLE_NAME_MAX_LENGTH,
  normalizeTeamspaceName as normalizeRoleName,
} from "@/lib/teamspaces/rules";
