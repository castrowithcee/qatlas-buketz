"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import type { ReactNode } from "react";
import { dropZone, type DropZone } from "./drag";
import { Menu } from "./menu";

export type PathStep = {
  href: string;
  name: string;
  /** Before the name, decorative. */
  sign?: ReactNode;
  /** False for an address that nothing may load ahead of time. */
  prefetch?: false;
  /** What can be dropped on it. */
  zone?: DropZone;
};

/** From this many steps on only the first and the last are shown, the others in a menu. */
const SHORTENED_FROM = 4;

const ROW = "text-muted flex min-w-0 items-center gap-1.5 text-sm";
const ITEM = `${ROW} @max-3xl:not-last:hidden`;

function Step({
  href,
  name,
  sign,
  zone,
  prefetch,
  className = ITEM,
  slashClass,
}: PathStep & { className?: string; slashClass?: string }) {
  return (
    <li className={className}>
      <Link
        href={href}
        prefetch={prefetch}
        data-tip={name}
        {...(zone && dropZone(zone))}
        className="hover:text-fg min-h-target inline-flex max-w-44 min-w-0 items-center gap-1.5"
      >
        {sign}
        <span className="truncate">{name}</span>
      </Link>
      <span aria-hidden="true" className={slashClass}>
        /
      </span>
    </li>
  );
}

/**
 * The way from the place down to a page, as links. A phone has only the way back. With `current`
 * the shown object ends the line, and a phone keeps the first step, which names the place.
 */
export function PagePath({
  steps,
  above = "Übergeordnete Seiten",
  current,
}: {
  steps: PathStep[];
  /** What the steps are that the menu holds. */
  above?: string;
  current?: ReactNode;
}) {
  const router = useRouter();
  const isShort = steps.length < SHORTENED_FROM;
  const hasCurrent = current !== undefined;
  const first = hasCurrent
    ? { className: ROW, slashClass: "max-md:hidden" }
    : {};
  // Whatever is between the first step and the shown object goes first.
  const middle = hasCurrent ? `${ITEM} max-md:hidden` : ITEM;
  return (
    <nav
      aria-label="Pfad"
      className={`min-w-0 ${hasCurrent ? "" : "max-md:hidden"}`}
    >
      <ol className="flex min-w-0 items-center gap-1.5">
        {isShort ? (
          steps.map((step, at) => (
            <Step
              key={step.href}
              {...step}
              {...(at === 0 ? first : { className: middle })}
            />
          ))
        ) : (
          <>
            <Step {...steps[0]!} {...first} />
            <li className={middle}>
              <Menu
                label={above}
                look="quiet"
                className="px-1.5!"
                items={steps.slice(1, -1).map(({ href, name, sign }) => ({
                  id: href,
                  label: name,
                  sign,
                }))}
                onSelect={(href) => router.push(href)}
              >
                <span aria-hidden="true">…</span>
                <span className="sr-only">{`${above} zeigen`}</span>
              </Menu>
              <span aria-hidden="true">/</span>
            </li>
            <Step {...steps.at(-1)!} className={middle} />
          </>
        )}
        {hasCurrent && (
          <li
            aria-current="page"
            className="text-fg min-w-0 truncate text-sm font-[550] max-md:hidden"
          >
            {current}
          </li>
        )}
      </ol>
    </nav>
  );
}
