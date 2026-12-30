import type { PoolClient } from "pg";
import type { Actor } from "@/lib/auth/actor";
import { withActingAccount } from "@/lib/db";
import { lockVersion, type VersionConflict } from "@/lib/db/version";
import { recordChange } from "@/lib/sync";
import {
  changeDenied,
  mayRead,
  versionsDenied,
  type InstructionsDenied,
  type InstructionsTarget,
} from "./access";
import { checkInstructions } from "./text";

export type { InstructionsDenied, InstructionsTarget } from "./access";
export * from "./applying";
export * from "./text";
export * from "./versions";

/**
 * What agents are told about how to work: one text for a workspace, one for a project and one for an agent. All of them
 * count together, see applying.ts. Qatlas One hands them out and makes nobody follow them.
 */

export type Instructions = {
  /** Plain text, empty for none. Untrusted like everything that people write. */
  text: string;
  /** 0 while nothing was written yet. */
  version: number;
};

async function selectInstructions(
  client: PoolClient,
  id: string,
): Promise<Instructions> {
  const { rows } = await client.query<Instructions>(
    "SELECT text, version FROM instructions WHERE id = $1",
    [id],
  );
  return rows[0] ?? { text: "", version: 0 };
}

export type GetInstructionsResult =
  | {
      status: "ok";
      instructions: Instructions;
      /** Why the actor may not write them, null when it may. */
      changeDenied: "forbidden" | "totp_required" | null;
      seesVersions: boolean;
    }
  | { status: "not_found" };

export function getInstructions(
  actor: Actor,
  target: InstructionsTarget,
): Promise<GetInstructionsResult> {
  return withActingAccount<GetInstructionsResult>(actor, async (client) => {
    if (!(await mayRead(client, actor, target))) return { status: "not_found" };
    const denied = await changeDenied(client, actor, target);
    return {
      status: "ok",
      instructions: await selectInstructions(client, target.id),
      changeDenied: denied === "not_found" ? "forbidden" : denied,
      seesVersions: (await versionsDenied(client, actor, target)) === null,
    };
  });
}

export type SaveInstructionsResult =
  | { status: "saved"; instructions: Instructions }
  | { status: "too_long" | "invalid_characters" }
  | InstructionsDenied
  | VersionConflict;

/** Writes the text inside a transaction of the actor. The same text again makes no new version. */
export async function writeInstructions(
  client: PoolClient,
  actor: Actor,
  target: InstructionsTarget,
  text: string,
  version: number,
): Promise<SaveInstructionsResult> {
  const denied = await changeDenied(client, actor, target);
  if (denied) return { status: denied };
  const { kind, id } = target;
  const of = (wanted: InstructionsTarget["kind"]) =>
    kind === wanted ? id : null;
  // Without a text it counts as version 0, like none at all.
  await client.query(
    `INSERT INTO instructions (workspace_id, project_id, agent_id)
     VALUES (COALESCE($1::uuid, (SELECT p.workspace_id FROM project p WHERE p.id = $2::uuid)), $2::uuid, $3::uuid)
     ON CONFLICT (id) DO NOTHING`,
    [of("workspace"), of("project"), of("agent")],
  );
  const conflict = await lockVersion(client, "instructions", id, version);
  if (conflict) return conflict;
  await client.query("UPDATE instructions SET text = $2 WHERE id = $1", [
    id,
    text,
  ]);
  const saved = await selectInstructions(client, id);
  if (saved.version !== version && kind !== "agent") {
    const { rows } = await client.query<{ workspaceId: string }>(
      `SELECT workspace_id AS "workspaceId" FROM instructions WHERE id = $1`,
      [id],
    );
    await recordChange(client, {
      workspaceId: rows[0]!.workspaceId,
      projectId: of("project"),
      objectType: "instructions",
      objectId: id,
      kind: "upsert",
      version: saved.version,
    });
  }
  return { status: "saved", instructions: saved };
}

/** version is the one the change is based on, 0 for the first text. An empty text takes the instructions back. */
export async function saveInstructions(
  actor: Actor,
  target: InstructionsTarget,
  input: { text: string; version: number },
): Promise<SaveInstructionsResult> {
  const checked = checkInstructions(input.text);
  if (checked.status !== "ok") return checked;
  return withActingAccount(actor, (client) =>
    writeInstructions(client, actor, target, checked.text, input.version),
  );
}
