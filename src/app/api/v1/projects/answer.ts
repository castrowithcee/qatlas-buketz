import type { Project } from "@/lib/projects";

/** The project as the API shows it. */
export function toAnswer(found: Project) {
  const {
    id,
    name,
    code,
    hidesShortIds,
    personalAreaId,
    archived,
    version,
    customFields,
    sharing,
    roleName,
  } = found;
  const { responsibleGroup, statusId, lead, startDate, targetDate } = found;
  const { historyAccess } = found;
  const { color, description, webLinks, progress, instructionsVersion } = found;
  return {
    id,
    name,
    code,
    hidesShortIds,
    personalAreaId,
    archived,
    version,
    customFields,
    sharing,
    historyAccess,
    responsibleGroup,
    role: roleName,
    statusId,
    lead,
    startDate,
    targetDate,
    color,
    description,
    webLinks,
    progress,
    instructionsVersion,
  };
}
