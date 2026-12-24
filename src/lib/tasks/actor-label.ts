import type { EntryActor } from "./sql";

/** An actor as far as it is shown. `account` is left out where the viewer may not know who it was. */
export type ShownActor = {
  type: EntryActor["type"];
  tokenName: string | null;
  account?: { id?: string; name: string } | null;
};

export function actorLabel({ type, tokenName, account }: ShownActor): string {
  if (type === "agent") {
    // The name of another account's token is not always known.
    const name = tokenName === null ? "" : ` ‚${tokenName}‘`;
    if (account === undefined) return `Agent${name}`;
    return `Agent${name} für ${account?.name ?? "gelöschtes Konto"}`;
  }
  return account?.name ?? "Gelöschtes Konto";
}
