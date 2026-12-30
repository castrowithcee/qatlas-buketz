"use client";

import Link from "next/link";
import type { Area } from "./app-return";
import { buttonClass } from "./button";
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
  work: { title: "Arbeiten", icon: "briefcase", way: "Zurück zum Arbeiten" },
  instance: {
    title: "Instanz",
    icon: "server",
    way: "Zur Instanzverwaltung",
  },
} as const;

const TROUBLE = ", Störung";

function TroubleDot({ className = "" }: { className?: string }) {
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

// None of these links loads its page ahead of time: it is one that somebody has left, not the next one.

/** At the top of every sidebar. */
export function ModeSwitch({ modes }: { modes: Modes }) {
  return (
    <div className="p-2 pb-0">
      <div
        role="group"
        aria-label="Zwischen Arbeiten und Instanz wechseln"
        className="bg-active grid grid-cols-2 gap-0.5 rounded-[0.5625rem] p-[0.1875rem]"
      >
        {(["work", "instance"] as const).map((area) => (
          <Link
            key={area}
            href={modes.pages[area]}
            prefetch={false}
            aria-current={area === modes.current ? "true" : undefined}
            className="text-muted hover:text-fg aria-[current]:text-fg aria-[current]:bg-bg aria-[current]:border-control rounded-control min-h-target flex min-w-0 items-center justify-center gap-1.5 border border-transparent px-1 text-[0.8125rem] aria-[current]:font-semibold"
          >
            <Icon name={AREAS[area].icon} className="size-3.5" />
            <span className="min-w-0 truncate">
              {AREAS[area].title}
              {area === "instance" && modes.hasTrouble && (
                <span className="sr-only">{TROUBLE}</span>
              )}
            </span>
            {area === "instance" && modes.hasTrouble && <TroubleDot />}
          </Link>
        ))}
      </div>
    </div>
  );
}

/** While the sidebar is folded, beside the button that brings it back. */
export function ModeButton({ modes }: { modes: Modes }) {
  const area = other(modes);
  const { icon, way } = AREAS[area];
  const hasTrouble = area === "instance" && modes.hasTrouble;
  return (
    <Link
      href={modes.pages[area]}
      prefetch={false}
      aria-label={hasTrouble ? way + TROUBLE : way}
      data-tip={way}
      className={`${buttonClass("quiet", "square")} relative`}
    >
      <Icon name={icon} />
      {hasTrouble && <TroubleDot className="absolute top-0.5 right-0.5" />}
    </Link>
  );
}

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
