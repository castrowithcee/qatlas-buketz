/** Who shares the tasks of a project with others: everybody who may edit, or only managers. */
export const PROJECT_SHARING = ["editors", "managers"] as const;
export type ProjectSharing = (typeof PROJECT_SHARING)[number];
