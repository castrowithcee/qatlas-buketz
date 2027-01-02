"use client";

import { useTranslations } from "next-intl";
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

export function TroubleDot({ className = "" }: { className?: string }) {
  return (
    <span
      aria-hidden="true"
      data-trouble
      className={`bg-notice size-2 shrink-0 rounded-full ${className}`}
    />
  );
}

/** In the bar of the instance, the last place: back to working. */
export function WorkBarItem({
  href,
  className,
}: {
  href: string;
  className: string;
}) {
  const t = useTranslations("frame");
  return (
    <li className="border-line min-w-0 flex-1 border-l">
      <Link
        href={href}
        // Not the next page, but one that somebody has left.
        prefetch={false}
        className={`${className} text-fg!`}
      >
        <Icon name="briefcase" className="size-5" />
        <span className="max-w-full break-words hyphens-auto">{t("work")}</span>
      </Link>
    </li>
  );
}

/** At the top of "Mehr" of an instance admin who is working: the way to the instance. */
export function InstanceRow({
  modes,
  onOpen,
}: {
  modes: Modes | null;
  onOpen: () => void;
}) {
  const t = useTranslations("frame");
  if (modes?.current !== "work") return null;
  return (
    <Link
      href={modes.pages.instance}
      prefetch={false}
      onClick={onOpen}
      className="bg-raise hover:bg-hover rounded-control flex min-h-15 w-full shrink-0 items-center gap-3 px-3 py-2"
    >
      <Icon name="server" />
      <span className="min-w-0 flex-1 break-words">
        <span className="block font-semibold">
          {t("instanceAdministration")}
        </span>
        <span className="text-muted block text-sm">
          {t(modes.hasTrouble ? "troubleAndAdmin" : "instanceAdmin")}
        </span>
      </span>
      {modes.hasTrouble && <TroubleDot />}
    </Link>
  );
}
