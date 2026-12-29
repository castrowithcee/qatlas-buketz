import type { Actor } from "@/lib/auth/actor";
import { withActingAccount } from "@/lib/db";
import {
  selectByShortId,
  toResolved,
  type ResolvedShortId,
  type ShortIdScope,
} from "./short-id";

/** The one task that a short id leads to. */
export function resolveShortId(
  actor: Actor,
  shortId: string,
  scope?: ShortIdScope,
): Promise<ResolvedShortId> {
  return withActingAccount(actor, async (client) =>
    toResolved(
      (await selectByShortId(client, [shortId], scope)).get(shortId),
      scope,
    ),
  );
}
