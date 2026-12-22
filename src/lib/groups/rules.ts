/**
 * What a group may look like: named and described like a teamspace. Without database access, so
 * client components can use it too.
 */
export {
  TEAMSPACE_DESCRIPTION_MAX_LENGTH as GROUP_DESCRIPTION_MAX_LENGTH,
  TEAMSPACE_NAME_MAX_LENGTH as GROUP_NAME_MAX_LENGTH,
  normalizeTeamspaceDescription as normalizeGroupDescription,
  normalizeTeamspaceName as normalizeGroupName,
} from "@/lib/teamspaces/rules";
