/**
 * Who acts in a domain operation: always an account, and the API token it came in with, if any.
 * A token never carries rights of its own: the rights come from accountId, and the database
 * narrows them to the restriction of the token (see src/lib/db/acting.ts). An operation that acts
 * for a request must therefore pass the actor on whole, not only its account.
 */
export type Actor = Readonly<{
  accountId: string;
  tokenId?: string;
  /** The operation that everything it does belongs to, over several transactions, see src/lib/bases/operation.ts. */
  operationId?: string;
  /** The request writes in the chat and nowhere else, which a token that only reads otherwise may do as well. */
  writesChat?: true;
}>;

export function accountActor(accountId: string): Actor {
  return { accountId };
}
