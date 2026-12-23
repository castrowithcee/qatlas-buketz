import type { Claim } from "@/lib/tasks";
import { Icon } from "./icons";

/** Who acted, as history, comments and claims report it. */
export type ActorRef = Claim["claimant"];

export function actorLabel({ type, tokenName, account }: ActorRef): string {
  if (type === "agent") {
    // The name of another account's token is not always known.
    const name = tokenName === null ? "" : ` ‚${tokenName}‘`;
    return `Agent${name} für ${account?.name ?? "gelöschtes Konto"}`;
  }
  return account?.name ?? "Gelöschtes Konto";
}

/** A person is a circle with initials, an agent a filled square with a robot. */
export function Actor({
  actor,
  prefix = "",
  suffix = "",
}: {
  actor: ActorRef;
  /** Words around the name, rendered with it as one text. */
  prefix?: string;
  suffix?: string;
}) {
  const agent = actor.type === "agent";
  return (
    <span className="inline-flex max-w-full items-center gap-2">
      <span
        aria-hidden="true"
        data-kind={actor.type}
        className={`inline-flex size-7 shrink-0 items-center justify-center text-xs font-medium ${agent ? "bg-fg text-bg rounded-control" : "bg-active text-fg rounded-full"}`}
      >
        {agent ? (
          <Icon name="agent" className="size-5" />
        ) : (
          (actor.account?.name ?? "?")
            .split(" ")
            .map((part) => part[0])
            .slice(0, 2)
            .join("")
        )}
      </span>
      <span className="min-w-0 break-words">
        {`${prefix}${actorLabel(actor)}${suffix}`}
      </span>
    </span>
  );
}
