import type { Actor } from "@/lib/auth/actor";
import {
  readChatInbox,
  type ChatInbox,
  type ReadChatInboxResult,
} from "@/lib/chat";
import { inTurn, isShuttingDown, subscribe } from "./stream";

/**
 * Waits until something is in the inbox of an agent. Like a stream it holds no database connection meanwhile: the shared
 * listener wakes it when a message concerns the agent, wherever that was written, and it takes its turn to read with the
 * rights of that moment.
 */

/** Each holds a connection of the client open. As many as an agent and the ones it left behind need. */
export const CHAT_INBOX_WAITS = 3;

const waiting = new Map<string, number>();

export type WaitForChatInbox = {
  /** What was read before, without anything new. */
  before: ChatInbox;
  limit: number;
  waitMs: number;
  signal: AbortSignal;
  /** Throws when the credentials of the caller no longer count. Asked after every read, so that nothing gets past it. */
  authenticate: () => Promise<void>;
};

/** Nothing new when the time is over. Null when the token waits as often as it may. */
export async function waitForChatInbox(
  actor: Actor,
  workspaceId: string,
  { before, limit, waitMs, signal, authenticate }: WaitForChatInbox,
): Promise<ReadChatInboxResult | null> {
  const holder = actor.tokenId!;
  const others = waiting.get(holder) ?? 0;
  if (others >= CHAT_INBOX_WAITS) return null;
  waiting.set(holder, others + 1);
  const { agentId } = before;
  let nothing = before;
  const until = Date.now() + waitMs;
  // Something may have come since the read before.
  let due = true;
  let resume = () => {};
  const wake = () => {
    due = true;
    resume();
  };
  const unsubscribe = subscribe([agentId, actor.accountId], {
    wake,
    chat: (id) => {
      if (id === null || id === workspaceId.toLowerCase()) wake();
    },
    chatRead: () => {},
    chatAgent: () => {},
  });
  signal.addEventListener("abort", wake);
  try {
    for (;;) {
      if (!due) {
        await new Promise<void>((resolve) => {
          const timer = setTimeout(resolve, until - Date.now());
          resume = () => {
            clearTimeout(timer);
            resolve();
          };
        });
      }
      due = false;
      // Nobody waits any more, or the client has to ask another process.
      if (signal.aborted || isShuttingDown()) return nothing;
      const isOver = Date.now() >= until;
      const found = await inTurn(
        () => false,
        async () => {
          const read = await readChatInbox(actor, workspaceId, {
            // Past what the token may not read.
            after: nothing,
            limit,
          });
          await authenticate();
          return read;
        },
      );
      if (isOver || found.status !== "ok" || found.items.length > 0) {
        return found;
      }
      nothing = found;
    }
  } finally {
    unsubscribe();
    signal.removeEventListener("abort", wake);
    const left = waiting.get(holder)! - 1;
    if (left > 0) waiting.set(holder, left);
    else waiting.delete(holder);
  }
}
