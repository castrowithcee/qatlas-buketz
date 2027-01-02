"use client";

import { useRouter } from "next/navigation";
import {
  createContext,
  useEffect,
  useRef,
  useState,
  useTransition,
  type ReactNode,
} from "react";
import type { PlaceKind } from "@/lib/permissions";
import { HOME_PATH, SIGN_IN_PATH } from "@/lib/auth/routes";
import { buttonClass } from "./button";
import {
  followChanges,
  shownIn,
  shownInPersonal,
  type Change,
  type Connection,
} from "./follow-changes";
import { Icon } from "./icons";
import { losePages, takeRescuedTexts } from "./open-pages";
import {
  handOver,
  OfferedTexts,
  takeOwnTexts,
  UNAVAILABLE,
  type OwnText,
} from "./own-text";
import { pagesChanged } from "./page-tree-store";
import { RescuedTextSheet } from "./rescued-text";
import { ConnectionTold, RESTORED_TEXT, useRestored } from "./save-state";
import { projectKey } from "./use-save";

/**
 * Takes what was entered in a lost place off this device and offers it: at once, and again when
 * nothing more can come.
 */
export function takeLost(
  accountId: string,
  placeId: string,
  offer: (texts: OwnText[], complete: boolean) => void,
) {
  const cleared = losePages(placeId);
  const rescued = () =>
    takeRescuedTexts().map(({ text, isTask }) => ({
      label: isTask ? "Beschreibung" : "Seite",
      text,
    }));
  const own = [...takeOwnTexts(projectKey(accountId, placeId)), ...rescued()];
  offer(own, false);
  void cleared.finally(() => offer([...own, ...rescued()], true));
}

/** Whether the page is just being read again. A ref, so that nothing is drawn anew for it. */
export const IsRefreshing = createContext<{ readonly current: boolean }>({
  current: false,
});

/**
 * Where a plain click on a link in the text of a page leads within the app, null for any other one. Links with a
 * hash stay with the browser, which goes to the part of the page.
 */
function contentAddress(event: MouseEvent): string | null {
  const { target, button, ctrlKey, metaKey, shiftKey, altKey } = event;
  if (event.defaultPrevented || button !== 0) return null;
  if (ctrlKey || metaKey || shiftKey || altKey) return null;
  if (!(target instanceof Element) || !target.closest(".page-content")) {
    return null;
  }
  const link = target.closest<HTMLAnchorElement>("a[href]");
  if (
    !link ||
    (link.target && link.target !== "_self") ||
    link.hasAttribute("download")
  ) {
    return null;
  }
  // There a click only sets the cursor.
  const area = link.closest("[contenteditable]");
  if (area && area.getAttribute("contenteditable") !== "false") return null;
  const { origin, pathname, search, hash } = new URL(link.href);
  return origin === window.location.origin &&
    pathname.startsWith("/workspaces/") &&
    hash === ""
    ? pathname + search
    : null;
}

/**
 * Keeps the pages of a project or teamspace, or a page about the whole workspace, up to date and
 * says when that is not possible.
 */
export function LivePlace({
  accountId,
  workspaceId,
  place = null,
  concerns,
  children,
}: {
  accountId: string;
  workspaceId: string;
  /** Null for the whole workspace. */
  place?: { kind: PlaceKind; id: string; inPersonalArea?: boolean } | null;
  /** Which changes the page shows; by default those of its place. Stable between renders. */
  concerns?: (change: Change) => boolean;
  children: ReactNode;
}) {
  const placeId = place?.id ?? null;
  const inPersonalArea = place?.inPersonalArea ?? false;
  const router = useRouter();
  const [connection, setConnection] = useState<Connection>("ok");
  const [texts, setTexts] = useState<OwnText[]>([]);
  const [refreshing, startRefresh] = useTransition();
  const isRefreshing = useRef(false);
  const follower = useRef<ReturnType<typeof followChanges>>(null);

  useEffect(() => {
    const following = followChanges({
      workspaceId,
      placeId,
      concerns:
        concerns ?? (inPersonalArea ? shownInPersonal : shownIn)(placeId ?? ""),
      refresh() {
        isRefreshing.current = true;
        startRefresh(() => router.refresh());
      },
      onPages: pagesChanged,
      onConnection(next) {
        setConnection(next);
        if (next !== "lost") return;
        // Before the pages go away with the place.
        takeLost(accountId, placeId ?? "", (all, complete) => {
          setTexts(all);
          // The navigation, the router and the memory of the tab still hold what is gone. The page
          // that answers the address then offers the texts. Not earlier: whatever takes them before
          // the load would lose them to it.
          if (complete && handOver(accountId, all)) window.location.reload();
        });
      },
    });
    follower.current = following;
    return following.stop;
  }, [accountId, workspaceId, placeId, inPersonalArea, concerns, router]);

  // Safari ends a refresh as soon as it leaves for another page, and Next.js then loads this one anew instead.
  useEffect(() => {
    function onClick(event: MouseEvent) {
      const address = contentAddress(event);
      if (address === null) return;
      event.preventDefault();
      router.push(address);
    }
    document.addEventListener("click", onClick);
    return () => document.removeEventListener("click", onClick);
  }, [router]);

  useEffect(() => {
    if (refreshing) return;
    isRefreshing.current = false;
    follower.current?.refreshed();
  }, [refreshing]);

  if (connection === "lost") return <AccessLost texts={texts} />;
  return (
    <IsRefreshing value={isRefreshing}>
      <ConnectionTold value={connection}>
        <RescuedTextSheet />
        {children}
      </ConnectionTold>
      <ConnectionBanner connection={connection} />
    </IsRefreshing>
  );
}

/** Says when a page cannot be kept up to date, and for a moment that it can again. */
export function ConnectionBanner({
  connection,
  isSlow = false,
}: {
  connection: Connection;
  /** What is shown is from an earlier visit, and its successor takes long. */
  isSlow?: boolean;
}) {
  const { restored } = useRestored(
    connection === "offline",
    connection === "ok",
  );
  // Fixed at the top: it moves nothing of the page.
  return (
    <div className="pointer-events-none fixed inset-x-0 top-[calc(max(env(safe-area-inset-top),var(--top-bar))+0.5rem)] z-40 flex flex-col items-center gap-2 px-4">
      <div role="status">
        {connection === "offline" && (
          <p className={`${BANNER} bg-notice-soft text-notice`}>
            <Icon name="warning" />
            Keine Verbindung. Stand eventuell veraltet.
          </p>
        )}
        {isSlow && connection === "ok" && (
          <p className={`${BANNER} bg-notice-soft text-notice`}>
            <Icon name="warning" />
            Wird noch geladen. Stand eventuell veraltet.
          </p>
        )}
        {restored && (
          <p className={`${BANNER} bg-surface text-positive`}>
            <Icon name="check" />
            {RESTORED_TEXT}
          </p>
        )}
      </div>
      {connection === "signed_out" && (
        <p
          role="alert"
          className={`${BANNER} bg-surface text-fg pointer-events-auto`}
        >
          <Icon name="warning" />
          <span>
            Du bist abgemeldet.{" "}
            <a href={SIGN_IN_PATH} className="underline">
              Zur Anmeldung
            </a>
          </span>
        </p>
      )}
    </div>
  );
}

/** Keeps the page trees of the sidebar up to date. */
export function FollowPages({ workspaceId }: { workspaceId: string }) {
  useEffect(
    () =>
      followChanges({
        workspaceId,
        concerns: () => false,
        refresh: () => {},
        onPages: pagesChanged,
        onConnection: () => {},
      }).stop,
    [workspaceId],
  );
  return null;
}

const BANNER =
  "border-control rounded-box flex items-center gap-2 border p-3 text-sm shadow-lg";

/** Covers the whole app until the page is loaded anew. */
export function AccessLost({
  texts,
  back = { href: HOME_PATH, label: "Zur Startseite" },
}: {
  texts: OwnText[];
  back?: { href: string; label: string };
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => ref.current!.showModal(), []);
  return (
    <dialog
      ref={ref}
      aria-labelledby="access-lost"
      // It stays: there is nothing to go back to.
      onCancel={(event) => event.preventDefault()}
      onClose={(event) => event.currentTarget.showModal()}
      className="bg-surface text-fg m-0 h-dvh max-h-none w-full max-w-none overflow-y-auto p-6 text-center open:flex"
    >
      <div className="m-auto flex w-full max-w-2xl flex-col items-center gap-4">
        <h1 id="access-lost" className="text-2xl font-semibold">
          {UNAVAILABLE}
        </h1>
        <OfferedTexts texts={texts} />
        {/* A full load on purpose, too. */}
        <a href={back.href} className={buttonClass("primary")}>
          {back.label}
        </a>
      </div>
    </dialog>
  );
}
