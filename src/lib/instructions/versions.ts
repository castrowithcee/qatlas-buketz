import type { PoolClient } from "pg";
import type { Actor } from "@/lib/auth/actor";
import { withActingAccount } from "@/lib/db";
import { compareDocuments, type Comparison } from "@/lib/diff";
import { instant, personSql } from "@/lib/tasks/sql";
import {
  versionsDenied,
  type InstructionsDenied,
  type InstructionsTarget,
} from "./access";
import { writeInstructions, type SaveInstructionsResult } from "./index";

/**
 * Every text there was, the current one included. The database writes one with every change and nobody changes one
 * afterwards.
 */

export type InstructionsVersion = {
  /** The version that the instructions had with this text, counted from 1. */
  number: number;
  /** Always in person. A deleted account is called "Gelöschtes Konto". */
  author: { id: string; name: string } | null;
  createdAt: string;
};

const COLUMNS = `v.number, ${personSql("v.created_by")} AS author, ${instant("v.created_at")} AS "createdAt"`;

/** Runs read for whoever may see the versions. */
const reading = <T>(
  actor: Actor,
  target: InstructionsTarget,
  read: (client: PoolClient) => Promise<T>,
): Promise<T | InstructionsDenied> =>
  withActingAccount<T | InstructionsDenied>(actor, async (client) => {
    const denied = await versionsDenied(client, actor, target);
    return denied ? { status: denied } : read(client);
  });

async function selectVersion(
  client: PoolClient,
  { id }: InstructionsTarget,
  number: number,
): Promise<(InstructionsVersion & { text: string }) | undefined> {
  const { rows } = await client.query<InstructionsVersion & { text: string }>(
    `SELECT ${COLUMNS}, v.text FROM instructions_version v WHERE v.instructions_id = $1 AND v.number = $2`,
    [id, number],
  );
  return rows[0];
}

export type ListInstructionsVersionsResult =
  | { status: "ok"; items: InstructionsVersion[]; next: number | null }
  | InstructionsDenied;

/** Without their texts, the newest first. after is the number of the last one of the page before. */
export function listInstructionsVersions(
  actor: Actor,
  target: InstructionsTarget,
  input: { limit: number; after: number | null },
): Promise<ListInstructionsVersionsResult> {
  return reading(actor, target, async (client) => {
    const { rows } = await client.query<InstructionsVersion>(
      `SELECT ${COLUMNS} FROM instructions_version v
        WHERE v.instructions_id = $1 AND ($2::integer IS NULL OR v.number < $2)
        ORDER BY v.number DESC LIMIT $3`,
      [target.id, input.after, input.limit + 1],
    );
    const items = rows.slice(0, input.limit);
    return {
      status: "ok" as const,
      items,
      next: rows.length > input.limit ? items.at(-1)!.number : null,
    };
  });
}

export type GetInstructionsVersionResult =
  | { status: "ok"; version: InstructionsVersion & { text: string } }
  | InstructionsDenied;

export function getInstructionsVersion(
  actor: Actor,
  target: InstructionsTarget,
  number: number,
): Promise<GetInstructionsVersionResult> {
  return reading<GetInstructionsVersionResult>(
    actor,
    target,
    async (client) => {
      const version = await selectVersion(client, target, number);
      return version ? { status: "ok", version } : { status: "not_found" };
    },
  );
}

export type CompareInstructionsVersionsResult =
  | ({ status: "ok"; from: number; to: number } & Comparison)
  | InstructionsDenied;

export function compareInstructionsVersions(
  actor: Actor,
  target: InstructionsTarget,
  from: number,
  to: number,
): Promise<CompareInstructionsVersionsResult> {
  return reading<CompareInstructionsVersionsResult>(
    actor,
    target,
    async (client) => {
      const before = await selectVersion(client, target, from);
      const after = await selectVersion(client, target, to);
      if (!before || !after) return { status: "not_found" };
      // As titles, so that line 1 is the first line of the text.
      const document = ({ text }: { text: string }) => ({
        title: text,
        body: "",
      });
      return {
        status: "ok",
        from,
        to,
        ...compareDocuments(document(before), document(after), {
          before: `version ${from}`,
          after: `version ${to}`,
        }),
      };
    },
  );
}

/** Writes the text of a version again, as a new one. version is the current one that the restoring is based on. */
export function restoreInstructionsVersion(
  actor: Actor,
  target: InstructionsTarget,
  number: number,
  version: number,
): Promise<SaveInstructionsResult> {
  return reading<SaveInstructionsResult>(actor, target, async (client) => {
    const found = await selectVersion(client, target, number);
    return found
      ? writeInstructions(client, actor, target, found.text, version)
      : { status: "not_found" };
  });
}
