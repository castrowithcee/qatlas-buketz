import type { Actor } from "@/lib/auth/actor";
import { getBaseExportSize, type BaseExportSize } from "@/lib/bases";
import { MAX_BASE_ENTRIES } from "@/lib/import/bases/rules";
import {
  MAX_ARCHIVE_ENTRIES,
  MAX_ENTRY_BYTES,
  MAX_INPUT_BYTES,
} from "@/lib/reader/protocol";

/**
 * Whether the export of a base is more than its import takes, as far as that shows without reading the values:
 * how large base.json gets does not. The contents of files are stored in the ZIP as they are.
 */
export const isBeyondImport = ({
  entries,
  tables,
  files,
  bytes,
  largest,
}: BaseExportSize): boolean =>
  entries > MAX_BASE_ENTRIES ||
  bytes > MAX_INPUT_BYTES ||
  largest > MAX_ENTRY_BYTES ||
  // base.json, missing.json and a CSV per table come beside them.
  files + tables + 2 > MAX_ARCHIVE_ENTRIES;

export async function exceedsImportLimits(
  actor: Actor,
  baseId: string,
): Promise<boolean> {
  const size = await getBaseExportSize(actor, baseId);
  return size !== null && isBeyondImport(size);
}
