import type { PoolClient } from "pg";
import { readAuthEnv } from "@/lib/auth/config";
import { runAtEnd } from "@/lib/db";
import type { LinkKind, LinkTarget } from "./address";
import {
  findDescriptionLinks,
  listBlockFiles,
  listBlockReferences,
  listShownBases,
} from "./derive";

/** Keeps the derived links in step with the texts and tells the changes about both ends. */

type Client = Pick<PoolClient, "query">;
export type ChangedEnd = { kind: LinkKind; id: string };

/**
 * Records that the links of these objects changed, for those who follow them, without a new version.
 * Each entry names its own object only. source: the object whose links changed. When that is a page,
 * a board or a task in a personal area or its projects, the ends outside of these are told nothing.
 * Call it last, like recordChange.
 */
export async function recordLinkChanges(
  client: Client,
  ends: ChangedEnd[],
  source: string,
): Promise<void> {
  if (ends.length === 0) return;
  await runAtEnd(client, async () => {
    await client.query(
      "SELECT app.record_link_changes($1::text[], $2::uuid[], $3)",
      [ends.map(({ kind }) => kind), ends.map(({ id }) => id), source],
    );
  });
}

/** What a description links to. Every address of an object holds this, so a text without it needs no parsing. */
export const linksOfDescription = (description: string): LinkTarget[] =>
  description.includes("/workspaces/")
    ? findDescriptionLinks(description, readAuthEnv().publicUrl)
    : [];

/**
 * Derives the references of a task from its description, in the transaction that writes it. Returns
 * the other ends that changed, for recordLinkChanges.
 */
export async function setTaskReferences(
  client: Client,
  taskId: string,
  description: string,
): Promise<ChangedEnd[]> {
  const targets = linksOfDescription(description);
  const { rows } = await client.query<ChangedEnd>(
    `SELECT end_kind AS kind, end_id AS id FROM app.set_task_references($1, $2, $3)`,
    [taskId, targets.map(({ kind }) => kind), targets.map(({ id }) => id)],
  );
  return rows;
}

/** The same for entries of a table of a base, with what linksOfDescription found in their new texts. */
export async function setEntryReferences(
  client: Client,
  tableId: string,
  entries: { id: string; references: LinkTarget[] }[],
): Promise<ChangedEnd[]> {
  const { rows } = await client.query<ChangedEnd>(
    `SELECT end_kind AS kind, end_id AS id FROM app.set_entry_references($1, $2::jsonb)`,
    [
      tableId,
      JSON.stringify(entries.map(({ id, references }) => ({ id, references }))),
    ],
  );
  return rows;
}

/** The same for the blocks of a page. */
export async function setPageReferences(
  client: Client,
  pageId: string,
  content: unknown[],
): Promise<ChangedEnd[]> {
  const found = listBlockReferences(content, readAuthEnv().publicUrl);
  const { rows } = await client.query<ChangedEnd>(
    `SELECT end_kind AS kind, end_id AS id FROM app.set_page_references($1, $2, $3, $4)`,
    [
      pageId,
      found.map(({ block }) => block),
      found.map(({ kind }) => kind),
      found.map(({ id }) => id),
    ],
  );
  return rows;
}

/** Derives which files the blocks of a page show. */
export async function setPageFileUsages(
  client: Client,
  pageId: string,
  content: unknown[],
): Promise<void> {
  const found = listBlockFiles(content);
  await client.query("SELECT app.set_page_file_usages($1, $2, $3)", [
    pageId,
    found.map(({ block }) => block),
    found.map(({ id }) => id),
  ]);
}

/** Derives which bases a page shows. */
export async function setPageBaseUsages(
  client: Client,
  pageId: string,
  content: unknown[],
): Promise<void> {
  await client.query("SELECT app.set_page_base_usages($1, $2)", [
    pageId,
    listShownBases(content),
  ]);
}
