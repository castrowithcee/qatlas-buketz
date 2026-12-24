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
  /** What can be dropped on it. */
  zone?: DropZone;
};

/** From this many steps on only the first and the last are shown, the others in a menu. */
const SHORTENED_FROM = 4;

const ITEM =
  "text-muted flex min-w-0 items-center gap-1.5 text-sm @max-3xl:not-last:hidden";

const slash = <span aria-hidden="true">/</span>;

function Step({ href, name, sign, zone }: PathStep) {
  return (
    <li className={ITEM}>
      <Link
        href={href}
        title={name}
        {...(zone && dropZone(zone))}
        className="hover:text-fg min-h-target inline-flex max-w-44 min-w-0 items-center gap-1.5"
      >
        {sign}
        <span className="truncate">{name}</span>
      </Link>
      {slash}
    </li>
  );
}

/** The way from the place down to a page, as links. A phone has only the way back. */
export function PagePath({
  steps,
  above = "Übergeordnete Seiten",
}: {
  steps: PathStep[];
  /** What the steps are that the menu holds. */
  above?: string;
}) {
  const router = useRouter();
  const isShort = steps.length < SHORTENED_FROM;
  return (
    <nav aria-label="Pfad" className="min-w-0 max-md:hidden">
      <ol className="flex min-w-0 items-center gap-1.5">
        {isShort ? (
          steps.map((step) => <Step key={step.href} {...step} />)
        ) : (
          <>
            <Step {...steps[0]!} />
            <li className={ITEM}>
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
              {slash}
            </li>
            <Step {...steps.at(-1)!} />
          </>
        )}
      </ol>
    </nav>
  );
}
