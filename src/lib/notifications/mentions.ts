import type { Nodes } from "mdast";
import type { PoolClient } from "pg";
import type { Actor } from "@/lib/auth/actor";
import { withActingAccount } from "@/lib/db";
import { BY_NAME, findPeople } from "@/lib/people";
import { parseMarkdown } from "@/lib/pages/format/parser";
import { LimitError } from "@/lib/pages/format/parser-limits";
import {
  AGENT_MENTION_PREFIXES,
  MENTION_PREFIXES,
  mentionedAccount,
  mentionedAccountId,
  mentionedAgent,
  type WatchedKind,
} from "./rules";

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

/** Each once. Reads the text as the app shows it, so a mention in code is none. */
function find(
  markdown: string,
  signs: string[],
  idOf: (node: Nodes) => string | null,
): string[] {
  if (!signs.some((it) => markdown.includes(it))) return [];
  // As the parser takes it.
  const source = markdown.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");
  const found = new Set<string>();
  try {
    // A stack instead of recursion, because marks may be nested thousands of times.
    const nodes: Nodes[] = [parseMarkdown(source)];
    while (nodes.length > 0) {
      const node = nodes.pop()!;
      const id = idOf(node);
      if (id) found.add(id);
      if ("children" in node) nodes.push(...node.children.toReversed());
    }
  } catch (error) {
    if (!(error instanceof LimitError)) throw error;
    return [];
  }
  return [...found];
}

/**
 * The accounts that the Markdown of a comment names in mentions. A text beyond the limits that keep parsing
 * fast has no mentions.
 */
export const findMentions = (markdown: string): string[] =>
  find(markdown, [...MENTION_PREFIXES, ":mention"], mentionedBy);

/** The agents that a message of the chat names in the same way. */
export const findAgentMentions = (markdown: string): string[] =>
  find(markdown, AGENT_MENTION_PREFIXES, (node) =>
    node.type === "link" ? mentionedAgent(node.url) : null,
  );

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
 * Whom the actor can mention in a task, on a page, at an entry of a base or in a channel of the chat, by name, optionally
 * only those who have every word of a text in their name or that of a group. Null when it does not see the object.
 */
export async function listMentionable(
  actor: Actor,
  at: MentionPlace,
  input: {
    name?: string;
    limit: number;
    after: MentionablePerson | null;
  },
): Promise<{
  items: MentionablePerson[];
  next: MentionablePerson | null;
} | null> {
  const page = await findPeople(
    actor,
    { kind: "mentionable", at },
    {
      text: input.name,
      limit: input.limit,
      after: input.after && { rank: BY_NAME, ...input.after },
      byName: true,
    },
  );
  return (
    page && {
      items: page.items.map(({ id, name }) => ({ id, name })),
      next: page.next && { id: page.next.id, name: page.next.name },
    }
  );
}
