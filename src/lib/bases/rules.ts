/**
 * What a base and its tables may look like: named and described like a teamspace. Without database
 * access, so client components can use it too.
 */
export {
  TEAMSPACE_DESCRIPTION_MAX_LENGTH as BASE_DESCRIPTION_MAX_LENGTH,
  TEAMSPACE_NAME_MAX_LENGTH as BASE_NAME_MAX_LENGTH,
  normalizeTeamspaceDescription as normalizeBaseDescription,
  normalizeTeamspaceName as normalizeBaseName,
} from "@/lib/teamspaces/rules";

/** How many entries of a table one call may write. */
export const MAX_WRITTEN_ENTRIES = 1000;
