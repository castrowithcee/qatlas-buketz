"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { buttonClass } from "@/app/_ui/button";
import { EmptyState } from "@/app/_ui/empty-state";
import { dropPageData } from "@/app/_ui/own-text";
import type { PickedPlace } from "@/app/_ui/place-picker";
import { inspectionStatePath } from "@/lib/auth/routes";

/** How often the server is asked whether the inspection still goes on, while the tab is visible. */
export const CHECK_MS = 15_000;

/** What ended while this tab showed it. Outside of React: going back may show a kept page anew. */
const over = new Set<string>();
const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};
function endHere(inspectionId: string) {
  over.add(inspectionId);
  for (const listener of listeners) listener();
}
/** The answers of the server that were shown before. One that comes back is a kept one. */
const shown = new Set<string>();

type Inspected = {
  workspaceId: string;
  inspectionId: string;
  /** The places of the team that take a copy. */
  places: PickedPlace[];
  /** Asks at once, after an answer that says that something is not there. */
  check: () => void;
  /** Takes away what is shown, once it is certain that the inspection is over. */
  end: () => void;
};
const Context = createContext<Inspected | null>(null);

/** Only below the guard. */
export const useInspected = () => useContext(Context)!;

/** Says nothing of whether there is an area. */
export function NotOpen({ home }: { home: { href: string; back: string } }) {
  return (
    <main className="mx-auto w-full max-w-2xl p-4 md:p-6">
      <EmptyState
        title="Dieser Bereich ist nicht offen"
        action={
          <Link href={home.href} className={buttonClass()}>
            {home.back}
          </Link>
        }
      >
        Nur das Mitglied und eingeladene Personen sehen ihn.
      </EmptyState>
    </main>
  );
}

/**
 * Shows what an inspection opened only as long as it goes on. It may end while a page is open, by
 * time or by somebody else, and a page that the browser or the router kept may be older than its end.
 */
export function InspectionGuard({
  workspaceId,
  inspectionId,
  places,
  endsAt,
  answer,
  home,
  children,
}: {
  workspaceId: string;
  inspectionId: string;
  places: PickedPlace[];
  endsAt: string | null;
  /** Another one for each answer of the server. */
  answer: string;
  home: { href: string; back: string };
  children: ReactNode;
}) {
  const router = useRouter();
  const isOver = useSyncExternalStore(
    subscribe,
    () => over.has(inspectionId),
    () => false,
  );
  const [isKnown, setKnown] = useState(() => !shown.has(answer));
  useEffect(() => void shown.add(answer), [answer]);

  const end = useCallback(() => {
    endHere(inspectionId);
    // The document and the router still hold what was shown.
    dropPageData();
    router.refresh();
  }, [inspectionId, router]);
  const check = useCallback(async () => {
    const response = await fetch(
      inspectionStatePath(workspaceId, inspectionId),
      { cache: "no-store" },
    ).catch(() => null);
    if (!response || response.status >= 500 || response.status === 429) {
      // Without an answer only the time counts that was set.
      if (endsAt && Date.parse(endsAt) <= Date.now()) end();
      return;
    }
    const state = response.ok
      ? ((await response.json().catch(() => null)) as { open: boolean } | null)
      : null;
    if (state?.open) setKnown(true);
    else end();
  }, [workspaceId, inspectionId, endsAt, end]);

  useEffect(() => {
    if (isOver) return;
    const look = () => {
      if (document.visibilityState === "visible") void check();
    };
    const onPageShow = (event: PageTransitionEvent) => {
      if (!event.persisted) return;
      setKnown(false);
      look();
    };
    if (!isKnown) look();
    const timer = setInterval(look, CHECK_MS);
    document.addEventListener("visibilitychange", look);
    window.addEventListener("focus", look);
    window.addEventListener("pageshow", onPageShow);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", look);
      window.removeEventListener("focus", look);
      window.removeEventListener("pageshow", onPageShow);
    };
  }, [isOver, isKnown, check]);

  if (isOver) {
    return (
      <div role="alert">
        <NotOpen home={home} />
      </div>
    );
  }
  if (!isKnown) {
    return (
      <p role="status" className="text-muted p-4 text-sm md:p-6">
        Zugriff wird geprüft…
      </p>
    );
  }
  return (
    <Context value={{ workspaceId, inspectionId, places, check, end }}>
      {children}
    </Context>
  );
}

/** In place of a page that found the inspection over. Without the guard the layout already says so. */
export function IsOver() {
  const end = useContext(Context)?.end;
  useEffect(() => end?.(), [end]);
  return null;
}
