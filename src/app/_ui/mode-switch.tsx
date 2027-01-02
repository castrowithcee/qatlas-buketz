"use client";

import Link from "next/link";
import type { Area } from "./app-return";
import { Icon } from "./icons";

/** The way between working and the instance, for an instance admin with a workspace. */
export type Modes = {
  current: Area;
  /** Where each of them was left. */
  pages: Record<Area, string>;
  /** Whether the overview of the instance knows of a trouble. */
  hasTrouble: boolean;
};

const AREAS = {
  work: { title: "Arbeiten", icon: "briefcase" },
  instance: { title: "Instanz", icon: "server" },
} as const;

export const TROUBLE = ", Störung";

export function TroubleDot({ className = "" }: { className?: string }) {
  return (
    <span
      aria-hidden="true"
      data-trouble
      className={`bg-notice size-2 shrink-0 rounded-full ${className}`}
    />
  );
}

const other = ({ current }: Modes): Area =>
  current === "work" ? "instance" : "work";

/** The last place in the bar of a phone. */
export function ModeBarItem({
  modes,
  className,
}: {
  modes: Modes;
  className: string;
}) {
  const area = other(modes);
  const hasTrouble = area === "instance" && modes.hasTrouble;
  return (
    <li className="border-line min-w-0 flex-1 border-l">
      <Link
        href={modes.pages[area]}
        // Not the next page, but one that somebody has left.
        prefetch={false}
        className={`${className} text-fg!`}
      >
        <Icon name={AREAS[area].icon} className="size-5" />
        <span className="max-w-full break-words hyphens-auto">
          {AREAS[area].title}
          {hasTrouble && <span className="sr-only">{TROUBLE}</span>}
        </span>
        {hasTrouble && (
          <TroubleDot className="absolute top-1.5 right-[max(0px,calc(50%-1.125rem))]" />
        )}
      </Link>
    </li>
  );
}
