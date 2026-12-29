import Link from "next/link";
import { useState } from "react";
import { Button } from "../button";
import { Icon } from "../icons";
import { Status } from "../status";
import { ShortId } from "../short-id";
import { Sign } from "../symbol";
import type { ChatLinkTarget, NamedObject } from "./api";
import { linkKey, type KnownTargets } from "./link-targets";
import { LOADING, NO_ACCESS, titleOf } from "./message-links";
import { LINK_KINDS } from "./message-text";

/** So many cards stand below a message at first. */
const SHOWN = 3;

// Always as high, so that nothing moves once it is known what is on it.
const card =
  "border-line bg-surface flex h-9 max-w-full min-w-0 items-center gap-2 rounded-[0.5625rem] border px-2.5 text-sm whitespace-nowrap pointer-coarse:h-target";

/** Of anything that a message can name, decorative. */
export const LinkSign = ({
  kind,
  id,
  symbol,
}: NamedObject & { symbol?: Parameters<typeof Sign>[0]["symbol"] }) =>
  kind === "task" || kind === "file" ? (
    <Icon
      name={kind === "task" ? "tasks" : "file"}
      className="text-muted size-4"
    />
  ) : (
    <Sign kind={kind} id={id} symbol={symbol} />
  );

function Card({
  named,
  target,
  isStill,
}: {
  named: NamedObject;
  target: ChatLinkTarget | undefined;
  isStill: boolean;
}) {
  const kind = <span className="sr-only">{`${LINK_KINDS[named.kind]}: `}</span>;
  if (!target?.access) {
    return (
      <span className={`${card} text-muted`} data-card={named.kind}>
        <LinkSign {...named} />
        {kind}
        <span className="truncate">{target ? NO_ACCESS : LOADING}</span>
      </span>
    );
  }
  const { status } = target;
  const content = (
    <>
      <LinkSign {...named} symbol={target.symbol} />
      {kind}
      <span className="min-w-0 truncate">
        <ShortId id={target.shortId} />
        {titleOf(target.title)}
      </span>
      {status && (
        <>
          <span className="sr-only">, Status: </span>
          <span className="max-w-[45%] shrink-0 [&>*]:whitespace-nowrap [&>*>:last-child]:truncate">
            <Status
              name={status.name}
              mark={status.mark}
              color={status.color}
              category={
                status.mark === "done" || status.mark === "discarded"
                  ? status.mark
                  : "open"
              }
            />
          </span>
        </>
      )}
    </>
  );
  return isStill ? (
    <span className={card} data-card={named.kind}>
      {content}
    </span>
  ) : (
    <Link
      href={target.href}
      prefetch={false}
      className={`${card} hover:border-control`}
      data-card={named.kind}
    >
      {content}
    </Link>
  );
}

/** A card for each object that a text names, as far as the account may see it. */
export function LinkCards({
  label,
  named,
  targets,
  first,
  isStill = false,
}: {
  label: string;
  named: readonly NamedObject[];
  targets: KnownTargets;
  /** One that is always in sight, such as the task made from the message. */
  first?: NamedObject;
  /** They only show what is named and lead nowhere. */
  isStill?: boolean;
}) {
  const [isWhole, setWhole] = useState(false);
  if (named.length === 0) return null;
  const always = named.filter((one) => one === first);
  const others = named.filter((one) => one !== first);
  const shown = isWhole
    ? named
    : [...others.slice(0, SHOWN - always.length), ...always];
  return (
    <div className="flex max-w-full min-w-0 flex-col items-start gap-1">
      <ul
        aria-label={label}
        className="flex max-w-full min-w-0 flex-col items-start gap-1"
      >
        {shown.map((one) => (
          <li key={linkKey(one)} className="flex max-w-full min-w-0">
            <Card
              named={one}
              target={targets.get(linkKey(one))}
              isStill={isStill}
            />
          </li>
        ))}
      </ul>
      {named.length > SHOWN && (
        <Button
          look="quiet"
          aria-expanded={isWhole}
          className="pointer-coarse:min-h-target! -ml-2 min-h-7! px-2! py-0! text-sm"
          onClick={() => setWhole(!isWhole)}
        >
          {isWhole ? "Weniger anzeigen" : `${named.length - SHOWN} weitere`}
        </Button>
      )}
    </div>
  );
}
