/** Who sees history and earlier versions: everybody who may edit, or only managers. */
export const PROJECT_HISTORY_ACCESS = ["editors", "managers"] as const;
export type ProjectHistoryAccess = (typeof PROJECT_HISTORY_ACCESS)[number];
