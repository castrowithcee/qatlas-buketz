"use client";

import Link from "next/link";
import { useRouter, useSelectedLayoutSegment } from "next/navigation";
import { startTransition, useOptimistic, useRef, useState } from "react";
import { Avatar } from "@/app/_ui/actor";
import { buttonClass } from "@/app/_ui/button";
import { Icon } from "@/app/_ui/icons";
import { Menu } from "@/app/_ui/menu";
import { peopleItems, usePeopleSearch } from "@/app/_ui/people-search";
import { useHeightVar } from "@/app/_ui/use-height-var";
import type { AppPerson } from "@/lib/apps";
import {
  baseAppPagePath,
  baseAppPath,
  baseAppSeenAsPath,
} from "@/lib/auth/routes";

/** What whoever manages an app chooses to see it with the eyes of somebody else, and what tells that it is so. */

type Address = { workspaceId: string; appId: string };

/** No person can have it. */
const OWN = "";
const OWN_NAME = "Eigene Sicht";

const ownPath = ({ workspaceId, appId }: Address, pageId: string | null) =>
  pageId
    ? baseAppPagePath(workspaceId, appId, pageId)
    : baseAppPath(workspaceId, appId);

export function SeenAsMenu({
  others,
  person,
  pageId,
  ...address
}: Address & {
  /** Beside those who have access to the app, who are searched: one without an account while it is public. */
  others: AppPerson[];
  /** Whose eyes it is seen with, null for the own ones. */
  person: AppPerson | null;
  /** The page in the address, null for the first one. */
  pageId: string | null;
}) {
  const router = useRouter();
  const [isOpen, setOpen] = useState(false);
  /** Already the last choice while its page is still loading, so that the one before it can be chosen again. */
  const [chosen, choose] = useOptimistic(person?.id ?? OWN);
  const people = usePeopleSearch(
    isOpen
      ? {
          scope: { kind: "app_eyes", appId: address.appId },
          known: person ? [person] : [],
        }
      : null,
    { fixed: [{ id: OWN, name: OWN_NAME }, ...others], chosen: [chosen] },
  );
  const label = "Ansehen als";
  return (
    <>
      <span
        aria-hidden="true"
        className="text-muted text-[0.8125rem] max-lg:hidden"
      >
        {label}
      </span>
      <Menu
        label={label}
        look="secondary"
        value={chosen}
        items={peopleItems(people, [chosen])}
        lookup={people.lookup}
        onToggle={setOpen}
        onSelect={(id) => {
          people.note(id);
          if (id === chosen) return;
          startTransition(() => {
            choose(id);
            router.push(
              id === OWN
                ? ownPath(address, pageId)
                : baseAppSeenAsPath(
                    address.workspaceId,
                    address.appId,
                    id,
                    pageId ?? undefined,
                  ),
            );
          });
        }}
        className="max-w-[min(16rem,38vw)] font-normal! md:max-w-[min(16rem,28vw)]"
      >
        <span className="sr-only">{label}: </span>
        {person && <Avatar name={person.name} id={person.id} />}
        <span className="min-w-0 truncate">{person?.name ?? OWN_NAME}</span>
      </Menu>
    </>
  );
}

/** Stays in sight as long as the app is seen that way. Below the page, where nothing else sticks. */
export function SeenAsNote({
  name,
  isLimited,
  ...address
}: Address & {
  /** Of the person, null for whoever has no account. */
  name: string | null;
  /** Something can be missing that only the person sees. */
  isLimited: boolean;
}) {
  const pageId = useSelectedLayoutSegment();
  const bar = useRef<HTMLElement>(null);
  useHeightVar(bar, "--pinned-bar");
  return (
    <aside
      ref={bar}
      data-pinned
      aria-label="Ansehen als"
      className="border-control bg-notice-soft text-fg sticky bottom-0 z-10 max-h-[40dvh] overflow-y-auto border-t"
    >
      <div className="mx-auto flex w-full max-w-[75.25rem] flex-wrap items-center gap-x-4 gap-y-2 pt-2 pr-[calc(env(safe-area-inset-right)+1rem)] pb-[calc(env(safe-area-inset-bottom)+0.5rem)] pl-[calc(env(safe-area-inset-left)+1rem)] text-sm">
        <Icon name="eye" className="size-4 shrink-0 max-md:hidden" />
        <p className="min-w-0 flex-1 basis-48 wrap-anywhere">
          {name === null ? (
            "Du siehst die App, wie sie ohne Konto im Internet steht."
          ) : (
            <>
              Du siehst die App mit den Augen von <strong>{name}</strong>.
            </>
          )}{" "}
          Ändern kannst du hier nichts.
          {isLimited &&
            " Werte aus Bereichen, die du selbst nicht siehst, können fehlen."}
        </p>
        <Link
          href={ownPath(address, pageId)}
          className={`${buttonClass()} shrink-0`}
        >
          Beenden
        </Link>
      </div>
    </aside>
  );
}
