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
  mentionedAccountId,
  type WatchedKind,
} from "./rules";
import { seesObject } from "./watch";

/**
 * Who can be mentioned, and mentions in the comments of a task or an entry of a base. For pages and descriptions, which are
 * stored while somebody writes, see text-mentions.ts. Only accounts that may see the object can be
 * mentioned, and only as far as the actor knows of their access. Any other mention is nothing but text.
 */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type MentionablePerson = { id: string; name: string };

function mentionedBy(node: Nodes): string | null {
  if (node.type === "link") return mentionedAccount(node.url);
  // What is copied from a page or description into a comment stays as it is written there.
  return node.type === "textDirective" && node.name === "mention"
    ? mentionedAccountId(node.attributes?.account)
    : null;
}

/**
 * The accounts that the Markdown of a comment names in mentions, each once. Reads the text as the app
 * shows it, so a mention in code is none. A text beyond the limits that keep parsing fast has no mentions.
 */
export function findMentions(markdown: string): string[] {
  if (![MENTION_PREFIX, ":mention"].some((it) => markdown.includes(it))) {
    return [];
  }
  // As the parser takes it.
  const source = markdown.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");
  const found = new Set<string>();
  try {
    // A stack instead of recursion, because marks may be nested thousands of times.
    const nodes: Nodes[] = [parseMarkdown(source)];
    while (nodes.length > 0) {
      const node = nodes.pop()!;
      const account = mentionedBy(node);
      if (account) found.add(account);
      if ("children" in node) nodes.push(...node.children.toReversed());
    }
  } catch (error) {
    if (!(error instanceof LimitError)) throw error;
    return [];
  }
  return [...found];
}

const NOTIFY = {
  task_comment: "app.notify_mentions",
  base_comment: "app.notify_entry_mentions",
};

/**
 * Notifies the accounts that a comment of the actor mentions, but none that it mentioned before the
 * change already. Part of the transaction that writes the comment, and before recordChange.
 */
export async function notifyMentions(
  client: Pick<PoolClient, "query">,
  table: keyof typeof NOTIFY,
  commentId: string,
  body: string,
  before = "",
): Promise<void> {
  const known = new Set(findMentions(before));
  const added = findMentions(body).filter((id) => !known.has(id));
  if (added.length === 0) return;
  await client.query(`SELECT ${NOTIFY[table]}($1, $2::uuid[])`, [
    commentId,
    added,
  ]);
}

/** Where somebody is mentioned. The project stands for a task that does not exist yet. */
export type MentionPlace = { kind: WatchedKind | "chat_channel"; id: string };

/** The accounts that may be mentioned at $1. */
const MENTIONABLE_SQL: Record<MentionPlace["kind"], string> = {
  task: "SELECT app.mentionable_accounts($1)",
  page: `SELECT a.id FROM page p, app.accounts_with_permission(p.place_id, 'project.view') AS a (id)
          WHERE p.id = $1`,
  project: "SELECT app.accounts_with_permission($1, 'project.view')",
  base_entry: "SELECT app.mentionable_at_base_entry($1)",
  chat_channel: "SELECT app.mentionable_in_chat($1)",
};

/**
 * The names to show for the mentions in these texts, by account id. A mention that is missing is to
 * be shown as plain text: its account does not see the object any more, or never did.
 */
export async function getMentionNames(
  actor: Actor,
  { kind, id }: MentionPlace,
  texts: string[],
): Promise<Record<string, string>> {
  const accounts = [...new Set(texts.flatMap(findMentions))];
  if (accounts.length === 0 || !UUID.test(id)) return {};
  return withActingAccount(actor, async (client) => {
    const result = await client.query<MentionablePerson>(
      `SELECT u.id, u.name FROM auth_user u
        WHERE u.id = ANY ($2::uuid[]) AND u.id IN (${MENTIONABLE_SQL[kind]})`,
      [id, accounts],
    );
    return Object.fromEntries(result.rows.map((one) => [one.id, one.name]));
  });
}

/**
 * Whom the actor can mention in a task, on a page, at an entry of a base or in a channel of the chat, by name,
 * optionally only names that contain a text. Null when it does not see the object.
 */
export function listMentionable(
  actor: Actor,
  { kind, id }: MentionPlace,
  input: {
    name?: string;
    limit: number;
    after: MentionablePerson | null;
  },
): Promise<{
  items: MentionablePerson[];
  next: MentionablePerson | null;
} | null> {
  if (!UUID.test(id)) return Promise.resolve(null);
  const wanted = input.name?.trim() ?? "";
  return withActingAccount(actor, async (client) => {
    if (!(await seesObject(client, kind, id))) return null;
    if (wanted.length > PERSON_NAME_MAX_LENGTH || wanted.includes("\0")) {
      return { items: [], next: null };
    }
    const result = await client.query<MentionablePerson>(
      `SELECT u.id, u.name FROM auth_user u
        WHERE u.id IN (${MENTIONABLE_SQL[kind]}) AND u.locked_at IS NULL
          AND u.name ILIKE $2
          AND ($3::text IS NULL OR (lower(u.name), u.id) > (lower($3), $4::uuid))
        ORDER BY lower(u.name), u.id
        LIMIT $5`,
      [
        id,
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
