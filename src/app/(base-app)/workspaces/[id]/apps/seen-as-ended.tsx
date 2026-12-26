"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { buttonClass } from "@/app/_ui/button";
import { WITHOUT_ACCOUNT_ID } from "@/lib/auth/routes";

const SEEN_AS = /^(\/workspaces\/[^/]+\/apps\/[^/]+)\/ansehen-als\/([^/]+)/;

/** The way back from the eyes of a person. By the address alone: it tells nothing of whether there is such an app. */
export function SeenAsEnded() {
  const [, own, personId] = SEEN_AS.exec(usePathname()) ?? [];
  if (!own) return null;
  return (
    <>
      <p>
        {personId === WITHOUT_ACCOUNT_ID
          ? "So, wie sie ohne Konto erscheint, kannst du die App nicht mehr ansehen. Vielleicht ist sie nicht mehr öffentlich, oder du verwaltest die App nicht mehr."
          : "Mit den Augen dieser Person kannst du die App nicht mehr ansehen. Vielleicht hat sie keinen Zugang mehr, oder du verwaltest die App nicht mehr."}
      </p>
      <Link href={own} className={`${buttonClass("primary")} self-start`}>
        Zur eigenen Sicht
      </Link>
    </>
  );
}
