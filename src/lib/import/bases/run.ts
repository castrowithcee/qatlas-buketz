import { protectionOf } from "@/lib/bases/shared";
import { StorageLimitError } from "@/lib/db/storage-limit";
import { StorageNotFoundError } from "@/lib/storage";
import { ArchiveFailure } from "../archive";
import type { ImportJob } from "../job";
import { executeBaseImport } from "./execute";
import { BaseImportFailure, whileCurrent } from "./job";
import { makeBasePreview } from "./preview";
import { readBaseUpload } from "./read";
import type { BaseImportStatus } from "./rules";

const STEPS: Partial<
  Record<BaseImportStatus, (job: ImportJob) => Promise<void>>
> = {
  reading: readBaseUpload,
  previewing: makeBasePreview,
  executing: executeBaseImport,
};

/** The one kind of job for imports into bases. The import tells what is to be done. */
export async function runBaseImport(
  payload: unknown,
  lastAttempt: boolean,
): Promise<void> {
  const job = payload as ImportJob;
  const status = await whileCurrent(job, async (client) => {
    const { rows } = await client.query<{ status: BaseImportStatus }>(
      "SELECT status FROM base_import WHERE id = $1",
      [job.importId],
    );
    return rows[0]!.status;
  });
  const step = status && STEPS[status];
  if (!step) return;
  try {
    await step(job);
  } catch (error) {
    const refused = protectionOf(error);
    // Another try would end the same way.
    const failure =
      error instanceof BaseImportFailure
        ? error
        : error instanceof ArchiveFailure
          ? new BaseImportFailure(error.code)
          : error instanceof StorageNotFoundError
            ? new BaseImportFailure("content_missing")
            : error instanceof StorageLimitError
              ? new BaseImportFailure("storage_limit_reached")
              : refused
                ? new BaseImportFailure(`base_${refused.status}`)
                : null;
    if (failure) return fail(job, failure);
    if (lastAttempt) await fail(job, new BaseImportFailure("internal"));
    throw error;
  }
}

async function fail(
  job: ImportJob,
  { code, detail }: BaseImportFailure,
): Promise<void> {
  await whileCurrent(job, (client) =>
    client.query(
      "UPDATE base_import SET status = 'failed', error_code = $2, error = $3 WHERE id = $1",
      [job.importId, code, detail && JSON.stringify(detail)],
    ),
  );
}
