"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { buttonClass } from "@/app/_ui/button";

const SEEN_AS = /^(\/workspaces\/[^/]+\/apps\/[^/]+)\/ansehen-als\//;

/** The way back from the eyes of a person. By the address alone: it tells nothing of whether there is such an app. */
export function SeenAsEnded() {
  const own = SEEN_AS.exec(usePathname())?.[1];
  if (!own) return null;
  return (
    <>
      <p>
        Mit den Augen dieser Person kannst du die App nicht mehr ansehen.
        Vielleicht hat sie keinen Zugang mehr, oder du verwaltest die App nicht
        mehr.
      </p>
      <Link href={own} className={`${buttonClass("primary")} self-start`}>
        Zur eigenen Sicht
      </Link>
    </>
  );
}
