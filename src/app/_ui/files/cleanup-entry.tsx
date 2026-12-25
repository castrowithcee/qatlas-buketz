"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { buttonClass } from "../button";
import { Menu } from "../menu";

/** The way to the cleanup page: a button, on a phone an entry of a menu. */
export function CleanupEntry({ href }: { href: string }) {
  const router = useRouter();
  return (
    <>
      <Link href={href} className={`${buttonClass("quiet")} max-md:hidden`}>
        Aufräumen
      </Link>
      <span className="flex size-[44px] shrink-0 md:hidden">
        <Menu
          label="Weitere Aktionen für Dateien"
          look="quiet"
          items={[{ id: href, label: "Aufräumen", icon: "trash" }]}
          onSelect={(id) => router.push(id)}
        />
      </span>
    </>
  );
}
