"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { AppAccessSheet } from "@/app/_ui/apps/access-sheet";
import { Button } from "@/app/_ui/button";
import { Icon } from "@/app/_ui/icons";
import { dayName, timeOf } from "@/app/_ui/history/history-list";
import { Menu } from "@/app/_ui/menu";
import { flatList } from "@/app/_ui/property";
import { LookTile } from "@/app/_ui/symbol";
import { appAddressPath, baseAppEditorPath } from "@/lib/auth/routes";

export type ListedApp = {
  id: string;
  name: string;
  icon: string | null;
  color: string | null;
  /** The name in its address, null while its id stands there. */
  address: string | null;
  pageCount: number;
  /** Null of one that is not published, which only whoever manages the base finds here. */
  publishedAt: string | null;
  /** Missing for whoever does not manage the base. */
  managed?: {
    isDraftNewer: boolean;
    /** The names of the first who have access, and how many there are. */
    holders: string[];
    holderCount: number;
    /** Whether everybody opens it without an account, or would if the workspace allowed it. */
    publicly: "open" | "resting" | null;
  };
};

function accessText({ pageCount, managed }: ListedApp): string {
  const pages = pageCount === 1 ? "1 Seite" : `${pageCount} Seiten`;
  if (!managed) return pages;
  const { holders, holderCount } = managed;
  const more = holderCount - holders.length;
  const access =
    managed.publicly === "open"
      ? "öffentlich"
      : holders.length === 0
        ? "nur, wer die Base sieht"
        : holders.join(", ") + (more > 0 ? ` und ${more} weitere` : "");
  const resting = managed.publicly === "resting" ? ". Öffentlich ruht" : "";
  return `${pages}, Zugang: ${access}${resting}`;
}

function stateText({ publishedAt, managed }: ListedApp, now: string): string {
  if (!publishedAt) return "Noch nicht veröffentlicht";
  return `Veröffentlicht: ${dayName(publishedAt, now)}, ${timeOf(publishedAt)}${managed?.isDraftNewer ? ". Der Entwurf ist neuer." : ""}`;
}

/** The apps of a base. The whole row opens one that is published. */
export function AppList({
  workspaceId,
  baseId,
  apps,
  now,
  canBuild = false,
}: {
  workspaceId: string;
  baseId: string;
  apps: ListedApp[];
  /** When the server rendered the page, so that both sides speak of the same day. */
  now: string;
  /** Whether the account may change the apps: it manages the base, which is not archived. */
  canBuild?: boolean;
}) {
  const router = useRouter();
  // Outside of the rows: an app may leave the list while its access is open.
  const [opened, setOpened] = useState<ListedApp | null>(null);
  return (
    <>
      <ul aria-label="Apps" className={flatList}>
        {apps.map((app) => {
          const { id, name, icon, color, address, publishedAt, managed } = app;
          return (
            <li
              key={id}
              className="has-[a:hover]:bg-hover has-[a:focus-visible]:outline-accent relative flex min-h-12 items-center gap-2.5 px-1 py-2 has-[a:focus-visible]:outline-2 has-[a:focus-visible]:-outline-offset-2"
            >
              <LookTile
                kind="base"
                name={name}
                look={{ icon, color, image: null }}
                size="list"
                fallback="appWindow"
              />
              <span className="text-muted flex min-w-0 flex-1 flex-col text-[0.8125rem] leading-[1.125rem] wrap-anywhere">
                <span className="text-fg text-sm leading-5 font-semibold">
                  {publishedAt ? (
                    <Link
                      prefetch={false}
                      href={appAddressPath(address ?? id)}
                      className="outline-none after:absolute after:inset-0"
                    >
                      {name}
                    </Link>
                  ) : (
                    name
                  )}
                </span>
                <span className="flex min-w-0 items-start gap-1.5">
                  {managed?.publicly === "open" && (
                    <Icon name="globe" className="mt-0.5 size-3.5 shrink-0" />
                  )}
                  <span className="min-w-0">{accessText(app)}</span>
                </span>
                <span>{stateText(app, now)}</span>
              </span>
              {managed && (
                // Above the link, which covers the row.
                <Button
                  className="relative shrink-0"
                  aria-haspopup="dialog"
                  onClick={() => setOpened(app)}
                >
                  Zugang<span className="sr-only"> zu {name}</span>
                </Button>
              )}
              {managed && canBuild && (
                // The editor needs more room than a phone has.
                <div className="relative shrink-0 max-[699px]:hidden">
                  <Menu
                    label={`Aktionen für ${name}`}
                    look="quiet"
                    items={[{ id: "edit", label: "Bearbeiten", icon: "edit" }]}
                    onSelect={() =>
                      router.push(baseAppEditorPath(workspaceId, id))
                    }
                  />
                </div>
              )}
            </li>
          );
        })}
      </ul>
      {opened && (
        <AppAccessSheet
          baseId={baseId}
          app={opened}
          onClose={() => setOpened(null)}
        />
      )}
    </>
  );
}
