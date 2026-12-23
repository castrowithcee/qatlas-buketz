import type { Nodes } from "mdast";
import type { PoolClient } from "pg";
import type { Actor } from "@/lib/auth/actor";
import { withActingAccount } from "@/lib/db";
import { parseMarkdown } from "@/lib/pages/format/parser";
import { LimitError } from "@/lib/pages/format/parser-limits";
import {
  MENTION_PREFIX,
  PERSON_NAME_MAX_LENGTH,
  mentionedAccount,
} from "./rules";

/**
 * Mentions in the comments of a task. Only accounts that may see the task can be mentioned, and only
 * as far as the actor knows of their access. Any other mention is nothing but text.
 */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type MentionablePerson = { id: string; name: string };

/**
 * The accounts that a Markdown text names in mentions, each once. Reads the text as the app shows
 * it, so a mention in code is none. A text beyond the limits that keep parsing fast has no mentions.
 */
export function findMentions(markdown: string): string[] {
  if (!markdown.includes(MENTION_PREFIX)) return [];
  // As the parser takes it.
  const source = markdown.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");
  const found = new Set<string>();
  try {
    // A stack instead of recursion, because marks may be nested thousands of times.
    const nodes: Nodes[] = [parseMarkdown(source)];
    while (nodes.length > 0) {
      const node = nodes.pop()!;
      const account = node.type === "link" ? mentionedAccount(node.url) : null;
      if (account) found.add(account);
      if ("children" in node) nodes.push(...node.children.toReversed());
    }
  } catch (error) {
    if (!(error instanceof LimitError)) throw error;
    return [];
  }
  return [...found];
}

/**
 * Notifies the accounts that a comment of the actor mentions, but none that it mentioned before the
 * change already. Part of the transaction that writes the comment, and before recordChange.
 */
export async function notifyMentions(
  client: Pick<PoolClient, "query">,
  commentId: string,
  body: string,
  before = "",
): Promise<void> {
  const known = new Set(findMentions(before));
  const added = findMentions(body).filter((id) => !known.has(id));
  if (added.length === 0) return;
  await client.query("SELECT app.notify_mentions($1, $2)", [commentId, added]);
}

/**
 * The names to show for the mentions in these texts, by account id. A mention that is missing is to
 * be shown as plain text: its account does not see the task any more, or never did.
 */
export async function getMentionNames(
  actor: Actor,
  taskId: string,
  texts: string[],
): Promise<Record<string, string>> {
  const accounts = [...new Set(texts.flatMap(findMentions))];
  if (accounts.length === 0 || !UUID.test(taskId)) return {};
  return withActingAccount(actor, async (client) => {
    const result = await client.query<MentionablePerson>(
      `SELECT u.id, u.name FROM auth_user u
        WHERE u.id = ANY ($2::uuid[]) AND u.id IN (SELECT app.mentionable_accounts($1))`,
      [taskId, accounts],
    );
    return Object.fromEntries(result.rows.map(({ id, name }) => [id, name]));
  });
}

/**
 * Whom the actor can mention at a task, by name, optionally only names that contain a text. Null when
 * it does not see the task.
 */
export function listMentionable(
  actor: Actor,
  taskId: string,
  input: {
    name?: string;
    limit: number;
    after: MentionablePerson | null;
  },
): Promise<{
  items: MentionablePerson[];
  next: MentionablePerson | null;
} | null> {
  if (!UUID.test(taskId)) return Promise.resolve(null);
  const wanted = input.name?.trim() ?? "";
  return withActingAccount(actor, async (client) => {
    const task = await client.query("SELECT 1 FROM task WHERE id = $1", [
      taskId,
    ]);
    if (!task.rowCount) return null;
    if (wanted.length > PERSON_NAME_MAX_LENGTH || wanted.includes("\0")) {
      return { items: [], next: null };
    }
    const result = await client.query<MentionablePerson>(
      `SELECT u.id, u.name FROM auth_user u
        WHERE u.id IN (SELECT app.mentionable_accounts($1))
          AND u.name ILIKE $2
          AND ($3::text IS NULL OR (lower(u.name), u.id) > (lower($3), $4::uuid))
        ORDER BY lower(u.name), u.id
        LIMIT $5`,
      [
        taskId,
        `%${wanted.replace(/[\\%_]/g, "\\$&")}%`,
        input.after?.name ?? null,
        input.after?.id ?? null,
        input.limit + 1,
      ],
    );
    const items = result.rows.slice(0, input.limit);
    return {
      items,
      next: result.rows.length > input.limit ? items.at(-1)! : null,
    };
  });
}
