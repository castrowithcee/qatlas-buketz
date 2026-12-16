import { Icon } from "./icons";

/** Who acted: a person, or an agent through the token of a person's account. */
export type ActorRef =
  | { kind: "person"; name: string; external?: boolean }
  | { kind: "agent"; name: string; account: string };

export function actorLabel(actor: ActorRef): string {
  return actor.kind === "agent"
    ? `Agent ‚${actor.name}‘ für ${actor.account}`
    : actor.name + (actor.external ? " (extern)" : "");
}

function initials(name: string): string {
  return name
    .split(" ")
    .map((part) => part[0])
    .slice(0, 2)
    .join("");
}

/** People are circles, agents are dark squares carrying the circle of their account. */
export function ActorMark({ actor }: { actor: ActorRef }) {
  if (actor.kind === "person") {
    return (
      <span
        aria-hidden="true"
        className="bg-active inline-flex size-7 shrink-0 items-center justify-center rounded-full text-xs font-medium"
      >
        {initials(actor.name)}
      </span>
    );
  }
  return (
    <span aria-hidden="true" className="relative inline-flex shrink-0 pr-1.5">
      <span className="bg-fg text-bg inline-flex size-7 items-center justify-center rounded-md">
        <Icon name="agent" className="size-5" />
      </span>
      <span className="bg-active border-surface absolute right-0 -bottom-1 inline-flex size-4 items-center justify-center rounded-full border text-[0.6875rem] leading-none font-medium">
        {actor.account[0]}
      </span>
    </span>
  );
}

export function Actor({ actor }: { actor: ActorRef }) {
  return (
    <span className="inline-flex min-w-0 items-center gap-2">
      <ActorMark actor={actor} />
      <span className="min-w-0">{actorLabel(actor)}</span>
    </span>
  );
}
