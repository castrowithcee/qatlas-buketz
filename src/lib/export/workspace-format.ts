import { CATALOGS } from "@/lib/catalogs/rules";

/** Without database access, so that the API contract can use it too. */
export const WORKSPACE_EXPORT_FORMAT = "qatlas-one-workspace";
/** Goes up when a member changes its meaning or goes away, not when one is added. */
export const WORKSPACE_EXPORT_FORMAT_VERSION = 1;

/** The page types are deprecated, see src/lib/pages/page-types.ts. */
export const EXPORTED_CATALOGS = [...CATALOGS, "page-types"] as const;
export type ExportedCatalog = (typeof EXPORTED_CATALOGS)[number];
