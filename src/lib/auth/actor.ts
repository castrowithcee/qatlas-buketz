/**
 * Who acts in a domain operation: always an account, and the API token it came in with, if any.
 * A token never carries rights of its own, so every check and every policy looks at accountId.
 * tokenId is for attribution and later narrowing only.
 */
export type Actor = Readonly<{ accountId: string; tokenId?: string }>;

export function accountActor(accountId: string): Actor {
  return { accountId };
}
