import type { Claim } from "@/lib/tasks";
import { Icon } from "./icons";

/** Who acted, as history, comments and claims report it. */
export type ActorRef = Claim["claimant"];

/** An actor as far as it is shown. `account` is left out where the viewer may not know who it was. */
export type ShownActor = {
  type: ActorRef["type"];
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

/** Both sides of the colours of an initials circle; actor.test.tsx checks their contrast. */
export function avatarColors(hue: number) {
  return {
    background: `light-dark(oklch(0.9 0.055 ${hue}), oklch(0.38 0.06 ${hue}))`,
    color: `light-dark(oklch(0.33 0.09 ${hue}), oklch(0.92 0.05 ${hue}))`,
  };
}

const hueOf = (key: string) =>
  [...key].reduce((hue, char) => (hue * 31 + char.codePointAt(0)!) % 360, 0);

/** Decorative, the name stands beside it: a circle with initials, an agent a rounded square. */
export function Avatar({
  name,
  id = name,
  agent = false,
}: {
  name: string;
  /** Keeps the colour of a person when the name changes. */
  id?: string;
  agent?: boolean;
}) {
  return (
    <span
      aria-hidden="true"
      data-kind={agent ? "agent" : "account"}
      className={`inline-flex size-[1.375rem] shrink-0 items-center justify-center text-[0.625rem] font-bold ${agent ? "bg-accent-soft text-accent rounded-[0.4375rem]" : "rounded-full"}`}
      style={agent ? undefined : avatarColors(hueOf(id))}
    >
      {agent ? (
        <Icon name="agent" className="size-3.5" />
      ) : (
        name
          .split(" ")
          .map((part) => part[0])
          .slice(0, 2)
          .join("")
      )}
    </span>
  );
}

export function Actor({
  actor,
  prefix = "",
  suffix = "",
}: {
  actor: ShownActor;
  /** Words around the name, rendered with it as one text. */
  prefix?: string;
  suffix?: string;
}) {
  return (
    <span className="inline-flex max-w-full items-center gap-2">
      <Avatar
        name={actor.account?.name ?? "?"}
        id={actor.account?.id}
        agent={actor.type === "agent"}
      />
      <span className="min-w-0 break-words">
        {`${prefix}${actorLabel(actor)}${suffix}`}
      </span>
    </span>
  );
}
