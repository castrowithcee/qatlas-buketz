import type { Actor } from "@/lib/auth/actor";

/** Whose personal area something lies in, for whoever looks at it. */
export type PersonalOwner = { own: boolean; ownerName: string };

export const personalOwner = (
  { owner }: { owner: { id: string; name: string } | null },
  actor: Pick<Actor, "accountId"> | null,
): PersonalOwner => ({
  own: owner !== null && owner.id === actor?.accountId,
  ownerName: owner?.name ?? "Gelöschtes Konto",
});

export const personalText = ({ own, ownerName }: PersonalOwner) =>
  own ? "Persönlich" : `Persönlich von ${ownerName}`;
