import type { PoolClient } from "pg";
import type { Actor } from "@/lib/auth/actor";
import { chatMessagePath, chatThreadPath } from "@/lib/auth/routes";
import { withSharedTransaction } from "@/lib/db";
import { clientHasProjectPermission } from "@/lib/permissions";
import { insertTask } from "@/lib/tasks";
import {
  holdChannel,
  mayExist,
  selectMessage,
  UUID,
  withChannel,
  type ChatMessage,
  type Closed,
} from "./shared";
import { taskFromText } from "./task-text";

export type CreateChatTaskResult =
  | {
      status: "created";
      taskId: string;
      projectId: string;
      message: ChatMessage;
    }
  | {
      status:
        /** The project does not exist for the actor or lies in another workspace. */
        | "project_not_found"
        /** It may not add tasks there. */
        | "project_forbidden"
        | "already_deleted";
    }
  /** The message has one that is not in the trash. taskId: null when the actor does not see it. */
  | { status: "task_exists"; taskId: string | null }
  /** Nothing the caller could mend, such as a rule for the fields of the project. */
  | { status: "invalid"; field: string; message: string }
  | Closed;

/** Takes everything back that was written before it was thrown. */
class Refused extends Error {
  constructor(readonly result: CreateChatTaskResult) {
    super(result.status);
  }
}

/** The task of the message, by id when the actor sees it. */
async function selectTaken(
  client: PoolClient,
  messageId: string,
): Promise<CreateChatTaskResult | null> {
  const { rows } = await client.query<{ taken: boolean; seen: string | null }>(
    `SELECT o.id IS NOT NULL AS taken, (SELECT t.id FROM task t WHERE t.id = o.id) AS seen
       FROM app.task_of_chat_message($1) o (id)`,
    [messageId],
  );
  return rows[0]?.taken
    ? { status: "task_exists", taskId: rows[0].seen }
    : null;
}

/**
 * Makes a task from a message or reply, whoever wrote it, for whoever is in the channel and may add
 * tasks to the project. From then on the message names it, and a second one is refused until the
 * first is in the trash. As part of a larger transaction a refusal has to end that.
 *
 * The channel is held first, as by whatever closes it, so of two at once the second one finds the
 * task. Writing goes on until the task is there: only then the head of the channel is held, and what
 * is recorded for the workspace comes last, see runAtEnd.
 */
export async function createTaskFromChatMessage(
  actor: Actor,
  workspaceId: string,
  channelId: string,
  messageId: string,
  projectId: string,
): Promise<CreateChatTaskResult> {
  if (!mayExist(actor, workspaceId, channelId, messageId)) {
    return { status: "not_found" };
  }
  try {
    return await withSharedTransaction(actor, () =>
      withChannel<CreateChatTaskResult>(
        actor,
        workspaceId,
        channelId,
        async (client, channel) => {
          const message = await selectMessage(client, channelId, messageId);
          if (!message) return { status: "not_found" };
          if (!channel.joined) return { status: "not_joined" };
          if (channel.archived) return { status: "archived" };
          if (!channel.canWrite) return { status: "read_only" };
          if (message.body === null) return { status: "already_deleted" };
          const taken = await selectTaken(client, messageId);
          if (taken) return taken;
          const found = UUID.test(projectId)
            ? await client.query<{ id: string }>(
                "SELECT id FROM project WHERE id = $1 AND workspace_id = $2",
                [projectId, workspaceId],
              )
            : null;
          const project = found?.rows[0]?.id;
          if (!project) return { status: "project_not_found" };
          if (
            !(await clientHasProjectPermission(client, project, "project.edit"))
          ) {
            return { status: "project_forbidden" };
          }
          const path = message.threadId
            ? chatThreadPath(
                channel.workspaceId,
                channel.id,
                message.threadId,
                message.id,
              )
            : chatMessagePath(channel.workspaceId, channel.id, message.id);
          const made = await insertTask(
            client,
            actor,
            { workspaceId: channel.workspaceId, projectIds: [project] },
            taskFromText(message.body, path, message.files[0]?.name),
          );
          if (made.status === "invalid") return made;
          if (made.status !== "created") throw new Error(made.status);
          const taskId = made.task.id;

          const state = await holdChannel(client, workspaceId, channelId);
          if (state !== "open") throw new Refused({ status: state });
          const now = await selectMessage(client, channelId, messageId);
          // Somebody has deleted it meanwhile.
          if (!now || now.deletedAt !== null) {
            throw new Refused({ status: "already_deleted" });
          }
          await client.query("SELECT app.link_chat_task($1, $2)", [
            messageId,
            taskId,
          ]);
          return {
            status: "created",
            taskId,
            projectId: project,
            message: (await selectMessage(client, channelId, messageId))!,
          };
        },
      ),
    );
  } catch (error) {
    if (error instanceof Refused) return error.result;
    throw error;
  }
}
