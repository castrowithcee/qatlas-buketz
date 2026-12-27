import type { TrashState } from "./trash";

/** What became of one content when all were restored, or why nothing could. */
export type RestoreOutcome = { restored: boolean; text: string };

export const RESULT_TEXTS: Record<
  Exclude<TrashState["state"], "open"> | "restored",
  string
> = {
  restored: "Wiederhergestellt",
  gone: "Endgültig gelöscht",
  place: "Der Ort ist selbst gelöscht",
  right: "Dir fehlt dort das Recht zum Wiederherstellen",
  archived: "Der Ort ist archiviert",
  missing: "Nicht mehr im Papierkorb",
};
