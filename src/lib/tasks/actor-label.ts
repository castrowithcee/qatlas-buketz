import type { EntryActor } from "./sql";

/** An actor as far as it is shown. `account` is left out where the viewer may not know who it was. */
export type ShownActor = {
  /** guest: somebody without an account, who may draw on a board. */
  type: EntryActor["type"] | "guest";
  tokenName: string | null;
  account?: { id?: string; name: string; workspaceAgent?: boolean } | null;
  /** Empty once nobody knows it any more. */
  guestName?: string;
  /** Whether a rule of a project did it for the account. */
  byRule?: boolean;
  /** Somebody without an account did it through a public app. */
  withoutAccount?: boolean;
};

/** An agent of a workspace wherever it is named. */
export const workspaceAgentLabel = (name: string) =>
  `Agent ‚${name}‘ des Workspace`;

export function actorLabel({
  type,
  tokenName,
  account,
  guestName,
  byRule,
  withoutAccount,
}: ShownActor): string {
  // The word comes first, so that no name can pass for that of a member.
  if (type === "guest") return guestName ? `Gast ‚${guestName}‘` : "Gast";
  if (withoutAccount) return "Ohne Konto";
  // It acts for nobody: its name is that of its account.
  if (account?.workspaceAgent) return workspaceAgentLabel(account.name);
  if (type === "agent") {
    // The name of another account's token is not always known.
    const name = tokenName === null ? "" : ` ‚${tokenName}‘`;
    if (account === undefined) return `Agent${name}`;
    return `Agent${name} für ${account?.name ?? "gelöschtes Konto"}`;
  }
  const name = account?.name ?? "Gelöschtes Konto";
  return byRule ? `${name} (durch eine Regel)` : name;
}
