"use client";

import Link from "next/link";
import type { ReactNode } from "react";
import { buttonClass } from "../button";
import { rememberOpened } from "../history/history-link";
import { Sign, type ObjectSymbol } from "../symbol";

/** A board where something else shows it: its name and place, the way to it and its picture. */
export function BoardCard({
  id,
  name,
  symbol,
  place,
  href,
  picture,
  children,
}: {
  id: string;
  name: string;
  symbol?: ObjectSymbol | null;
  place: string;
  href: string;
  picture: string;
  /** Behind the way to it. */
  children?: ReactNode;
}) {
  return (
    <div className="border-line rounded-content bg-bg flex flex-col overflow-hidden border">
      <div className="flex min-w-0 flex-wrap items-center gap-x-2 py-1.5 pr-1.5 pl-3">
        <Sign kind="board" id={id} symbol={symbol} />
        <span className="min-w-0 font-semibold wrap-anywhere">{name}</span>
        <span className="text-muted min-w-0 text-[0.8125rem] wrap-anywhere">
          {place}
        </span>
        <span className="ml-auto flex items-center gap-1">
          <Link
            href={href}
            // Not before it is opened: the page of a board brings much with it.
            prefetch={false}
            aria-label={`Öffnen: ${name}`}
            onClick={() => rememberOpened(href)}
            className={buttonClass()}
          >
            Öffnen
          </Link>
          {children}
        </span>
      </div>
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img
        src={picture}
        alt={`Vorschau von ${name}`}
        loading="lazy"
        decoding="async"
        draggable={false}
        className="board-picture border-line h-[10.625rem] w-full border-t object-contain p-2"
      />
    </div>
  );
}
