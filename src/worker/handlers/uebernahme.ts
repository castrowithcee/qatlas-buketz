import { deleteExpiredImports } from "@/lib/import";
import type { JobHandlers } from "../registry";

export const uebernahmeHandlers: JobHandlers = {
  "imports.cleanup": deleteExpiredImports,
};
