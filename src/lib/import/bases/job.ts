import type { PoolClient } from "pg";
import type { Actor } from "@/lib/auth/actor";
import { enqueue } from "@/lib/jobs";
import { EXECUTION_SHOWN_SQL, whileFound, type ImportJob } from "../job";
import type { BaseStructure } from "./format";
import type { BaseDecision } from "./mapping";
import type { BaseImportError, BaseImportFormat } from "./rules";

/** What the steps of the worker for an import into a base have in common. */

/** Runs apart from the other jobs, because a large base takes minutes. */
export const BASE_IMPORT_JOB = "base-imports.run";

/** Where an import goes and what it holds. source is known once it is read. */
export type ImportBase = {
  workspaceId: string;
  baseId: string;
  source: string;
  format: BaseImportFormat;
};

/** Ends the work on an import for good. */
export class BaseImportFailure extends Error {
  constructor(
    readonly code: BaseImportError,
    /** Where the file is wrong. Only whoever uploaded it reads that. */
    readonly detail: { path: string; message: string } | null = null,
  ) {
    super("The import cannot go on");
    this.name = "BaseImportFailure";
  }
}

const CLOSED: Partial<Record<string, BaseImportError>> = {
  archived: "base_archived",
  locked: "base_locked",
  restricted: "base_restricted",
};
/** Ends the work when an operation was refused because the base takes no changes now. */
export function throwWhenClosed({ status }: { status: string }): void {
  const code = CLOSED[status];
  if (code) throw new BaseImportFailure(code);
}

export async function enqueueBaseImport(
  client: PoolClient,
  actor: Actor,
  { id, version }: { id: string; version: number },
): Promise<void> {
  const job: ImportJob = {
    actor: { accountId: actor.accountId, tokenId: actor.tokenId },
    importId: id,
    version,
  };
  await enqueue(BASE_IMPORT_JOB, job, { client, maxAttempts: 3 });
}

/**
 * Runs fn in a transaction while the import waits for this very job, see whileFound. It does not any
 * more when somebody changed or discarded it, or the actor lost the token or the permission.
 */
export const whileCurrent = <T>(
  { actor, importId, version }: ImportJob,
  fn: (client: PoolClient, base: ImportBase) => Promise<T>,
): Promise<T | null> =>
  whileFound(
    actor,
    `SELECT i.workspace_id AS "workspaceId", i.base_id AS "baseId", i.source, i.format
       FROM base_import i WHERE i.id = $1 AND i.version = $2`,
    [importId, version],
    fn,
  );

export type StoredBaseMapping = {
  baseId: string;
  source: string;
  version: number;
  structure: BaseStructure;
  decisions: BaseDecision[];
};

/**
 * What was decided, or once the execution has begun what the preview made of everything. Null when the
 * actor does not see the import or it was not read.
 */
export async function selectBaseMapping(
  client: PoolClient,
  importId: string,
): Promise<StoredBaseMapping | null> {
  const { rows } = await client.query<StoredBaseMapping>(
    `SELECT i.base_id AS "baseId", i.source, i.version, i.structure,
            CASE WHEN ${EXECUTION_SHOWN_SQL} THEN i.objects ELSE i.mapping END AS decisions
       FROM base_import i WHERE i.id = $1 AND i.entry_count IS NOT NULL`,
    [importId],
  );
  return rows[0] ?? null;
}
