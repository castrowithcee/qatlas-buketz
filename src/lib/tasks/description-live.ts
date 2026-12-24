import type { PoolClient } from "pg";
import type { Actor } from "@/lib/auth/actor";
import { queryInTime, withActingAccount } from "@/lib/db";
import type { LiveAccess, LiveAgentChange, StoreLiveResult } from "@/lib/pages";
import {
  ConversionError,
  convertDescription,
  FORMAT_VERSION,
  readEditedDescription,
  type Target,
} from "@/lib/pages/collab";
import type { PageCopy } from "@/lib/pages/collab/copy";
import { listTargets } from "@/lib/pages/collab/targets";
import {
  holdFiles,
  selectTitles,
  type TargetTitle,
} from "@/lib/pages/content-titles";
import { markdownToPage } from "@/lib/pages/format/read";
import { UUID } from "@/lib/pages/read";
import {
  followSoon,
  insertChange,
  insertCheckpoint,
  lockDescription,
} from "./description-sql";
import { saveSoon } from "./description-version";
import { DESCRIPTION_MAX_LENGTH, isDescription } from "./rules";

/**
 * The description of a task that people have open, for the service `collab`, as
 * src/lib/pages/content-live.ts is for the content of a page. Unless an operation does it, all task IDs are checked by
 * the caller.
 */

type Live = {
  revision: number;
  format: number | null;
  /** Null when there is a log. */
  text: string | null;
  updates: Uint8Array[] | null;
};

/** What was stored after a revision, all of it without one. Null when the actor does not see the task. */
async function selectLive(
  client: PoolClient,
  taskId: string,
  after: number | null,
): Promise<Live | null> {
  const { rows } = await client.query<Live>(
    "SELECT revision, format, text, updates FROM app.live_task_description($1, $2)",
    [taskId, after],
  );
  return rows[0] ?? null;
}

/** After it there is nothing, which leaves the format. */
const LAST_REVISION = 2 ** 31 - 1;

const mayEdit = async (client: PoolClient, taskId: string) =>
  (
    await client.query<{ editable: boolean }>(
      "SELECT app.has_task_permission($1, 'project.edit') AS editable",
      [taskId],
    )
  ).rows[0]!.editable;

/** What the actor may do with an open description. Null when the actor does not see the task. */
export function checkLiveDescription(
  actor: Actor,
  taskId: string,
): Promise<"edit" | "view" | "newer_format" | null> {
  return withActingAccount(actor, async (client) => {
    const live = await selectLive(client, taskId, LAST_REVISION);
    if (!live) return null;
    // An editor would remove what it does not know.
    if ((live.format ?? 0) > FORMAT_VERSION) return "newer_format";
    return (await mayEdit(client, taskId)) ? "edit" : "view";
  });
}

export type LiveDescriptionConnection = {
  accountId: string;
  sessionId: string;
  taskId: string;
};

/** As checkLiveConnections of the pages. A task in the trash can only be read. */
export async function checkLiveDescriptions(
  connections: LiveDescriptionConnection[],
): Promise<LiveAccess[]> {
  const { rows } = await queryInTime<LiveAccess>(
    `SELECT signed_in AS "isSignedIn", workspace_id AS "workspaceId",
            may_view AS "canView", may_edit AS "canEdit", may_history AS "canSeeHistory"
       FROM app.live_task_access($1::uuid[], $2::uuid[], $3::uuid[])`,
    [
      connections.map(({ sessionId }) => sessionId),
      connections.map(({ accountId }) => accountId),
      connections.map(({ taskId }) => taskId),
    ],
  );
  return rows;
}

/** As readLiveAgentChanges of the pages: the caller decides who gets the names. */
export async function readLiveDescriptionAgentChanges(
  taskId: string,
  after: number,
  upTo: number,
): Promise<LiveAgentChange[]> {
  const { rows } = await queryInTime<LiveAgentChange>(
    `SELECT blocks, token_name AS "tokenName", account_name AS "accountName"
       FROM app.live_task_agent_changes($1::uuid, $2::integer, $3::integer)`,
    [taskId, after, upTo],
  );
  return rows;
}

/**
 * The current revision with the Markdown in it, only for a PageCopy: `since` of that is what may be
 * given out. Null when the actor does not see the task.
 */
export async function readLiveDescription(
  actor: Actor,
  taskId: string,
): Promise<{ revision: number; updates: Uint8Array[] } | null> {
  const live = await withActingAccount(actor, (client) =>
    selectLive(client, taskId, null),
  );
  if (!live) return null;
  const { revision, text, updates } = live;
  return {
    revision,
    updates: updates ?? [await convertDescription({ taskId, text: text! })],
  };
}

/** What was stored after a revision, or everything. Only for a PageCopy, like readLiveDescription. */
export async function readLiveDescriptionChanges(
  actor: Actor,
  taskId: string,
  revision: number,
): Promise<{ current: number; updates: Uint8Array[] } | null> {
  const live = await withActingAccount(actor, (client) =>
    selectLive(client, taskId, revision),
  );
  return live && { current: live.revision, updates: live.updates ?? [] };
}

/** Those that the actor sees from one of the projects, with their titles. Accounts depend on the project. */
async function selectSeen(
  client: PoolClient,
  taskId: string,
  targets: Target[],
): Promise<TargetTitle[]> {
  if (targets.length === 0) return [];
  const projects = await client.query<{ id: string }>(
    "SELECT project_id AS id FROM task_project WHERE task_id = $1 ORDER BY project_id",
    [taskId],
  );
  const result: TargetTitle[] = [];
  let left = targets;
  for (const { id } of projects.rows) {
    const seen = await selectTitles(client, id, left);
    left = withoutSeen(left, seen);
    result.push(...seen);
  }
  return result;
}

const withoutSeen = (targets: Target[], seen: Target[]) =>
  targets.filter(
    (target) =>
      !seen.some((it) => it.kind === target.kind && it.id === target.id),
  );

/** As readTargetTitles of the pages, for an open description. */
export async function readTaskTargetTitles(
  actor: Actor,
  taskId: string,
  targets: Target[],
): Promise<TargetTitle[]> {
  if (!UUID.test(taskId)) return [];
  return withActingAccount(actor, (client) =>
    selectSeen(client, taskId, targets),
  );
}

/** The titles of what Markdown texts of the task refer to, for who reads them. */
export async function readTextTargetTitles(
  actor: Actor,
  taskId: string,
  texts: string[],
): Promise<TargetTitle[]> {
  const content = texts
    // Parsing is only worth it where a reference or mention can be.
    .filter((text) => /:(ref|mention)/.test(text))
    .flatMap((text) => {
      const read = markdownToPage(text, "text");
      return read.ok ? (read.page.content ?? []) : [];
    });
  const targets = listTargets(content);
  return targets.length === 0
    ? []
    : readTaskTargetTitles(actor, taskId, targets);
}

/** The same for a description that is written before its task exists. */
export async function readProjectTargetTitles(
  actor: Actor,
  projectId: string,
  targets: Target[],
): Promise<TargetTitle[]> {
  if (!UUID.test(projectId)) return [];
  return withActingAccount(actor, async (client) => {
    const { rows } = await client.query("SELECT 1 FROM project WHERE id = $1", [
      projectId,
    ]);
    return rows.length > 0 ? selectTitles(client, projectId, targets) : [];
  });
}

/** The Markdown of the blocks as they are now. Null when no description may be like that. */
async function writeOut(state: Uint8Array): Promise<string | null> {
  try {
    const result = await readEditedDescription(state);
    return result.ok ? result.text : null;
  } catch (error) {
    if (!(error instanceof ConversionError)) throw error;
    if (error.code === "conversion_busy") throw error;
    // Sent again the same change would hold up everybody each time.
    return null;
  }
}

/**
 * Stores Yjs changes of an open description as its next revision. Works like storeLiveChange of the
 * pages, including what holds for `copy` afterwards. The version of the task stays.
 */
export function storeLiveDescription(
  actor: Actor,
  taskId: string,
  copy: Pick<PageCopy, "follow" | "join" | "state">,
  revision: number,
  changes: Uint8Array[],
): Promise<StoreLiveResult> {
  return withActingAccount(actor, async (client): Promise<StoreLiveResult> => {
    // Locks nothing without the right to edit, which the next step answers.
    await client.query("SELECT 1 FROM task WHERE id = $1 FOR KEY SHARE", [
      taskId,
    ]);
    if (!(await mayEdit(client, taskId))) {
      const { rows } = await client.query("SELECT 1 FROM task WHERE id = $1", [
        taskId,
      ]);
      return { status: rows.length > 0 ? "forbidden" : "not_found" };
    }
    const head = await lockDescription(client, taskId);
    let missed: Uint8Array[] = [];
    if (head.revision !== revision) {
      missed = (await selectLive(client, taskId, revision))!.updates!;
      copy.follow(missed);
    }
    const converted = head.stateRevision === null ? copy.state : null;
    const joined = copy.join(changes);
    if (joined.status !== "ok") return { status: joined.status };
    const { change, newTargets } = joined;
    if (!change) {
      return { status: "stored", revision: head.revision, updates: missed };
    }
    await holdFiles(client, newTargets);
    const seen = await selectSeen(client, taskId, newTargets);
    const [target] = withoutSeen(
      newTargets,
      seen.filter((it) => it.title !== null),
    );
    if (target) return { status: "unknown_target", target };
    const { state } = copy;
    const text = await writeOut(state);
    if (text === null) return { status: "invalid_change" };
    if (!isDescription(text)) {
      return {
        status:
          text.length > DESCRIPTION_MAX_LENGTH
            ? "page_too_large"
            : "invalid_change",
      };
    }
    // The text that this change is based on.
    if (converted) await insertCheckpoint(client, taskId, 0, converted);
    const next = await insertChange(
      client,
      actor,
      taskId,
      { ...change, state },
      text,
    );
    await saveSoon(client, taskId);
    await followSoon(client, actor, taskId);
    return {
      status: "stored",
      revision: next,
      updates: [...missed, change.update],
    };
  });
}
