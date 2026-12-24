import type { PoolClient } from "pg";
import type { Actor } from "@/lib/auth/actor";
import { enqueue } from "@/lib/jobs";
import type { ContentPlaceKind } from "@/lib/permissions";
import { whileFound } from "../job";
import type { PageImportError, PageImportFormat } from "./rules";

/** What the steps of the worker for an import of pages have in common. */

/** Runs apart from the other jobs, because reading a large collection takes minutes. */
export const PAGE_IMPORT_JOB = "page-imports.run";

// version is that of the import while the job may run. Whatever ends its work raises it.
export type PageImportJob = {
  actor: Actor;
  importId: string;
  version: number;
};
/** Where an import goes and what it comes from. */
export type ImportPlace = {
  workspaceId: string;
  placeId: string;
  kind: ContentPlaceKind;
  source: string;
  /** Known once it is read. */
  format: PageImportFormat;
};

/** Ends the work on an import for good. The code is all that is told. */
export class PageImportFailure extends Error {
  constructor(readonly code: PageImportError) {
    super("The import cannot go on");
    this.name = "PageImportFailure";
  }
}

export async function enqueuePageImport(
  client: PoolClient,
  actor: Actor,
  { id, version }: { id: string; version: number },
): Promise<void> {
  const job: PageImportJob = {
    actor: { accountId: actor.accountId, tokenId: actor.tokenId },
    importId: id,
    version,
  };
  await enqueue(PAGE_IMPORT_JOB, job, { client, maxAttempts: 3 });
}

/**
 * Runs fn in a transaction while the import waits for this very job, and keeps it that way until
 * the end. Null when it does not: somebody changed or discarded it, or the actor lost the token or
 * the permission. Domain operations of the actor inside fn join the transaction.
 */
export const whileCurrent = <T>(
  { actor, importId, version }: PageImportJob,
  fn: (client: PoolClient, place: ImportPlace) => Promise<T>,
): Promise<T | null> =>
  whileFound(
    actor,
    `SELECT i.workspace_id AS "workspaceId", i.place_id AS "placeId", i.source, i.format,
            (SELECT p.kind FROM place p WHERE p.id = i.place_id) AS kind
       FROM page_import i WHERE i.id = $1 AND i.version = $2`,
    [importId, version],
    fn,
  );
